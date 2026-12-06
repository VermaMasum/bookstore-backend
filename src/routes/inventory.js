const router = require('express').Router();
const prisma = require('../lib/prisma');
const multer = require('multer');
const { parse } = require('csv-parse/sync');

const upload = multer({ storage: multer.memoryStorage() });

// GET /api/inventory — full inventory list
router.get('/', async (req, res, next) => {
  try {
    const inventory = await prisma.inventory.findMany({
      include: {
        book: { include: { publisher: true } },
      },
      orderBy: { id: 'desc' },
    });
    // Attach the per-company breakdown. Unassigned = total - sum of company stock.
    const stocks = await prisma.companyStock.findMany({
      where: { quantity: { gt: 0 } },
      include: { company: { select: { id: true, name: true } } },
    });
    const byBook = {};
    for (const s of stocks) (byBook[s.bookId] ||= []).push({ companyId: s.companyId, companyName: s.company.name, quantity: s.quantity });
    const data = inventory.map((i) => {
      const companyStocks = (byBook[i.bookId] || []).sort((a, b) => b.quantity - a.quantity);
      const assigned = companyStocks.reduce((t, c) => t + c.quantity, 0);
      return { ...i, companyStocks, unassigned: Math.max(0, i.quantity - assigned) };
    });
    res.json({ success: true, data });
  } catch (err) {
    next(err);
  }
});

// GET /api/inventory/low-stock — books with qty < 10
router.get('/low-stock', async (req, res, next) => {
  try {
    const threshold = parseInt(req.query.threshold) || 10;
    const items = await prisma.inventory.findMany({
      where: { quantity: { lt: threshold } },
      include: { book: { include: { publisher: true } } },
      orderBy: { quantity: 'asc' },
    });
    res.json({ success: true, data: items });
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory/bulk-update
// POST /api/inventory/assign-company
// Move UNASSIGNED stock to a company (total stock does not change).
// body: { companyId, items?: [{ bookId, quantity }] }  — omit items to assign ALL unassigned stock
router.post('/assign-company', async (req, res, next) => {
  try {
    const companyId = parseInt(req.body.companyId);
    if (!companyId) return res.status(400).json({ success: false, message: 'Select a company' });
    const company = await prisma.company.findUnique({ where: { id: companyId } });
    if (!company) return res.status(404).json({ success: false, message: 'Company not found' });

    const moved = await prisma.$transaction(async (tx) => {
      const inventory = await tx.inventory.findMany();
      const stocks = await tx.companyStock.findMany();
      const assignedByBook = {};
      for (const st of stocks) assignedByBook[st.bookId] = (assignedByBook[st.bookId] || 0) + st.quantity;
      const unassignedOf = (inv) => Math.max(0, inv.quantity - (assignedByBook[inv.bookId] || 0));

      const wanted = Array.isArray(req.body.items) && req.body.items.length
        ? req.body.items.map(i => ({ bookId: parseInt(i.bookId), quantity: parseInt(i.quantity) }))
        : inventory.map(inv => ({ bookId: inv.bookId, quantity: unassignedOf(inv) }));

      let books = 0, units = 0;
      for (const w of wanted) {
        const inv = inventory.find(i => i.bookId === w.bookId);
        if (!inv || !(w.quantity > 0)) continue;
        const qty = Math.min(w.quantity, unassignedOf(inv));   // never more than what is unassigned
        if (qty <= 0) continue;
        await tx.companyStock.upsert({
          where: { companyId_bookId: { companyId, bookId: w.bookId } },
          update: { quantity: { increment: qty } },
          create: { companyId, bookId: w.bookId, quantity: qty },
        });
        books += 1; units += qty;
      }
      return { books, units };
    });

    res.json({ success: true, message: `Assigned ${moved.units} units (${moved.books} books) to ${company.name}`, data: moved });
  } catch (err) { next(err); }
});

router.post('/bulk-update', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.json({ success: false, message: 'No file uploaded' });

    const rows = parse(req.file.buffer.toString('utf8'), {
      columns: true, skip_empty_lines: true, trim: true,
    });

    let updated = 0;
    const skipped = [];

    for (const row of rows) {
      const bookId = parseInt(row.book_id);
      const stock = parseInt(row.stock);

      if (!bookId || isNaN(stock) || stock < 0) {
        skipped.push({ row: row.title || row.book_id, reason: 'Invalid book_id or stock value' });
        continue;
      }

      try {
        await prisma.inventory.update({ where: { bookId }, data: { quantity: stock } });
        updated++;
      } catch (rowErr) {
        skipped.push({ row: row.title || bookId, reason: rowErr.message });
      }
    }

    res.json({ success: true, data: { updated, skipped } });
  } catch (err) {
    next(err);
  }
});

// POST /api/inventory/bulk-update-json
router.post('/bulk-update-json', async (req, res, next) => {
  try {
    const { items } = req.body
    if (!Array.isArray(items) || items.length === 0)
      return res.json({ success: false, message: 'No items provided' })

    let updated = 0
    for (const { bookId, stock } of items) {
      if (!bookId || isNaN(parseInt(stock)) || parseInt(stock) < 0) continue
      await prisma.inventory.update({ where: { bookId: parseInt(bookId) }, data: { quantity: parseInt(stock) } })
      updated++
    }

    res.json({ success: true, data: { updated } })
  } catch (err) {
    next(err)
  }
})

// PUT /api/inventory/:bookId — manual stock adjustment
router.put('/:bookId', async (req, res, next) => {
  try {
    const { quantity, adjustment } = req.body;
    const bookId = parseInt(req.params.bookId);

    let updatedInventory;

    if (adjustment !== undefined) {
      // Relative adjustment (e.g. +5 or -3)
      const current = await prisma.inventory.findUnique({ where: { bookId } });
      if (!current) return res.status(404).json({ success: false, message: 'Inventory record not found' });
      updatedInventory = await prisma.inventory.update({
        where: { bookId },
        data: { quantity: current.quantity + parseInt(adjustment) },
        include: { book: true },
      });
    } else {
      // Absolute set
      updatedInventory = await prisma.inventory.update({
        where: { bookId },
        data: { quantity: parseInt(quantity) },
        include: { book: true },
      });
    }

    res.json({ success: true, data: updatedInventory });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
