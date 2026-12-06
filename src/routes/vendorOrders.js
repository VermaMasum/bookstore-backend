const router = require('express').Router();
const prisma = require('../lib/prisma');
const { deductCompanyStock } = require('../lib/companyStock');
const { normalizeDiscount, validateDiscount } = require('../lib/orderTotals');

router.get('/', async (req, res, next) => {
  try {
    const orders = await prisma.vendorOrder.findMany({
      include: {
        company: { select: { id: true, name: true } },
        sellingCompany: { select: { id: true, name: true } },
        items: { include: { book: true } },
        payments: true,
        invoice: { select: { id: true, invoiceNumber: true } },
      },
      orderBy: { orderDate: 'desc' },
    });
    res.json({ success: true, data: orders });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const order = await prisma.vendorOrder.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        company: { select: { id: true, name: true } },
        items: { include: { book: true } },
        payments: true,
      },
    });
    if (!order) return res.status(404).json({ success: false, message: 'Vendor order not found' });
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const { companyId, notes, items, sellingCompanyId, discountType, discountValue } = req.body;
    const subtotal = items.reduce((s, i) => s + parseFloat(i.unitPrice) * parseInt(i.quantity), 0);
    const discErr = validateDiscount(discountType, discountValue, subtotal);
    if (discErr) return res.status(400).json({ success: false, message: discErr });
    const disc = normalizeDiscount(discountType, discountValue);
    const order = await prisma.vendorOrder.create({
      data: {
        companyId: parseInt(companyId),
        discountType: disc.type,
        discountValue: disc.value,
        sellingCompanyId: sellingCompanyId ? parseInt(sellingCompanyId) : null,
        notes,
        items: {
          create: items.map(i => ({
            bookId: parseInt(i.bookId),
            quantity: parseInt(i.quantity),
            unitPrice: parseFloat(i.unitPrice),
          })),
        },
      },
      include: {
        company: { select: { id: true, name: true } },
        items: { include: { book: true } },
      },
    });
    res.status(201).json({ success: true, data: order });
  } catch (err) { next(err); }
});

router.put('/:id/dispatch', async (req, res, next) => {
  try {
    const orderId = parseInt(req.params.id);
    const order = await prisma.vendorOrder.findUnique({
      where: { id: orderId },
      include: { items: { include: { book: true } } },
    });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (order.status !== 'PENDING')
      return res.status(400).json({ success: false, message: 'Order cannot be dispatched in current status' });

    for (const item of order.items) {
      const inv = await prisma.inventory.findUnique({ where: { bookId: item.bookId } });
      if (!inv || inv.quantity < item.quantity)
        return res.status(400).json({ success: false, message: `Insufficient stock for "${item.book.title}"` });
    }

    // Claim the order atomically so two simultaneous requests cannot both deduct stock
    const ok = await prisma.$transaction(async (tx) => {
      const claimed = await tx.vendorOrder.updateMany({
        where: { id: orderId, status: 'PENDING' },
        data: { status: 'DISPATCHED' },
      });
      if (claimed.count === 0) return false;
      for (const item of order.items) {
        await tx.inventory.update({
          where: { bookId: item.bookId },
          data: { quantity: { decrement: item.quantity } },
        });
        // also take it from the selling company's own stock, if one was chosen
        await deductCompanyStock(tx, order.sellingCompanyId, item.bookId, item.quantity);
      }
      return true;
    });
    if (!ok) return res.status(400).json({ success: false, message: 'Order was already dispatched' });

    res.json({ success: true, message: 'Order dispatched and inventory deducted' });
  } catch (err) { next(err); }
});

router.put('/:id/deliver', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    const done = await prisma.vendorOrder.updateMany({ where: { id, status: 'DISPATCHED' }, data: { status: 'DELIVERED' } });
    if (done.count === 0)
      return res.status(400).json({ success: false, message: 'Only dispatched orders can be marked delivered' });
    const order = await prisma.vendorOrder.findUnique({ where: { id } });
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
});

router.put('/:id/cancel', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    const done = await prisma.vendorOrder.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    if (done.count === 0)
      return res.status(400).json({ success: false, message: 'Only pending orders can be cancelled' });
    const order = await prisma.vendorOrder.findUnique({ where: { id } });
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
});

module.exports = router;
