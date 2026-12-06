const router = require('express').Router();
const prisma = require('../lib/prisma');
const { addCompanyStock } = require('../lib/companyStock');
const { normalizeDiscount, validateDiscount } = require('../lib/orderTotals');

router.get('/', async (req, res, next) => {
  try {
    const orders = await prisma.purchaseOrder.findMany({
      include: {
        company: { select: { id: true, name: true } },
        items: { include: { book: true } },
      },
      orderBy: { orderDate: 'desc' },
    });
    res.json({ success: true, data: orders });
  } catch (err) { next(err); }
});

router.get('/:id', async (req, res, next) => {
  try {
    const order = await prisma.purchaseOrder.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        company: { select: { id: true, name: true } },
        items: { include: { book: true } },
      },
    });
    if (!order) return res.status(404).json({ success: false, message: 'Purchase order not found' });
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const { companyId, notes, items, discountType, discountValue } = req.body;
    const subtotal = items.reduce((s, i) => s + parseFloat(i.unitCost) * parseInt(i.quantity), 0);
    const discErr = validateDiscount(discountType, discountValue, subtotal);
    if (discErr) return res.status(400).json({ success: false, message: discErr });
    const disc = normalizeDiscount(discountType, discountValue);
    const order = await prisma.purchaseOrder.create({
      data: {
        companyId: parseInt(companyId),
        discountType: disc.type,
        discountValue: disc.value,
        notes,
        items: {
          create: items.map(i => ({
            bookId: parseInt(i.bookId),
            quantity: parseInt(i.quantity),
            unitCost: parseFloat(i.unitCost),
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

router.put('/:id/receive', async (req, res, next) => {
  try {
    const orderId = parseInt(req.params.id);
    const order = await prisma.purchaseOrder.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order) return res.status(404).json({ success: false, message: 'Order not found' });
    if (!['PENDING', 'PARTIAL'].includes(order.status))
      return res.status(400).json({ success: false, message: `Order is already ${order.status.toLowerCase()}` });

    // Claim the order atomically so two simultaneous requests cannot both add stock
    const ok = await prisma.$transaction(async (tx) => {
      const claimed = await tx.purchaseOrder.updateMany({
        where: { id: orderId, status: { in: ['PENDING', 'PARTIAL'] } },
        data: { status: 'RECEIVED' },
      });
      if (claimed.count === 0) return false;
      for (const item of order.items) {
        await tx.inventory.upsert({
          where: { bookId: item.bookId },
          update: { quantity: { increment: item.quantity } },
          create: { bookId: item.bookId, quantity: item.quantity },
        });
        // also credit the company this PO was placed with
        await addCompanyStock(tx, order.companyId, item.bookId, item.quantity);
      }
      return true;
    });
    if (!ok) return res.status(400).json({ success: false, message: 'Order was already received' });

    res.json({ success: true, message: 'Purchase order received and inventory updated' });
  } catch (err) { next(err); }
});

router.put('/:id/cancel', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    const done = await prisma.purchaseOrder.updateMany({
      where: { id, status: { in: ['PENDING', 'PARTIAL'] } },
      data: { status: 'CANCELLED' },
    });
    if (done.count === 0)
      return res.status(400).json({ success: false, message: 'Only pending orders can be cancelled' });
    const order = await prisma.purchaseOrder.findUnique({ where: { id } });
    res.json({ success: true, data: order });
  } catch (err) { next(err); }
});

module.exports = router;
