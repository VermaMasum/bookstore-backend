const router = require("express").Router();
const prisma = require("../lib/prisma");
const { deductCompanyStock } = require("../lib/companyStock");
const { normalizeDiscount, validateDiscount } = require("../lib/orderTotals");

// GET /api/school-orders
router.get("/", async (req, res, next) => {
  try {
    const orders = await prisma.schoolOrder.findMany({
      include: {
        school: true,
        bookSet: true,
        sellingCompany: true,
        items: { include: { book: true } },
        payments: true,
        invoice: true,
      },
      orderBy: { orderDate: "desc" },
    });
    res.json({ success: true, data: orders });
  } catch (err) {
    next(err);
  }
});

// GET /api/school-orders/:id
router.get("/:id", async (req, res, next) => {
  try {
    const order = await prisma.schoolOrder.findUnique({
      where: { id: parseInt(req.params.id) },
      include: {
        school: true,
        bookSet: true,
        items: { include: { book: true } },
        payments: true,
      },
    });
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "School order not found" });
    res.json({ success: true, data: order });
  } catch (err) {
    next(err);
  }
});

// POST /api/school-orders — create from multiple sets or manual items
router.post("/", async (req, res, next) => {
  try {
    const { schoolId, sets, notes, items, sellingCompanyId, discountType, discountValue } = req.body;
    let orderItems = items;

    if (sets && sets.length > 0) {
      const itemMap = {};
      for (const s of sets) {
        const qty = Math.max(1, parseInt(s.quantity) || 1);
        const set = await prisma.bookSet.findUnique({
          where: { id: parseInt(s.setId) },
          include: { items: { include: { book: true } } },
        });
        if (!set)
          return res
            .status(404)
            .json({ success: false, message: "Book set not found" });
        for (const si of set.items) {
          if (itemMap[si.bookId]) {
            itemMap[si.bookId].qtyOrdered += si.quantity * qty;
          } else {
            itemMap[si.bookId] = {
              bookId: si.bookId,
              qtyOrdered: si.quantity * qty,
              unitPrice: parseFloat(si.book.costPrice),
            };
          }
        }
      }
      orderItems = Object.values(itemMap);
    }

    const subtotal = orderItems.reduce((s, i) => s + parseFloat(i.unitPrice) * parseInt(i.qtyOrdered), 0);
    const discErr = validateDiscount(discountType, discountValue, subtotal);
    if (discErr) return res.status(400).json({ success: false, message: discErr });
    const disc = normalizeDiscount(discountType, discountValue);

    const order = await prisma.schoolOrder.create({
      data: {
        schoolId: parseInt(schoolId),
        discountType: disc.type,
        discountValue: disc.value,
        sellingCompanyId: sellingCompanyId ? parseInt(sellingCompanyId) : null,
        setId: null,
        notes,
        items: {
          create: orderItems.map((i) => ({
            bookId: parseInt(i.bookId),
            qtyOrdered: parseInt(i.qtyOrdered),
            qtyDelivered: 0,
            unitPrice: parseFloat(i.unitPrice),
          })),
        },
      },
      include: {
        school: true,
        bookSet: true,
        items: { include: { book: true } },
      },
    });
    res.status(201).json({ success: true, data: order });
  } catch (err) {
    next(err);
  }
});

// PUT /api/school-orders/:id/deliver — update delivered qty, deduct inventory
router.put("/:id/deliver", async (req, res, next) => {
  try {
    const orderId = parseInt(req.params.id);
    const { deliveries } = req.body;
    // deliveries: [{ itemId, qtyDelivered }]

    const order = await prisma.schoolOrder.findUnique({
      where: { id: orderId },
      include: { items: true },
    });
    if (!order)
      return res
        .status(404)
        .json({ success: false, message: "Order not found" });

    if (order.status === "CANCELLED")
      return res
        .status(400)
        .json({ success: false, message: "Cannot deliver a cancelled order" });

    const updates = [];
    const inventoryDeductions = [];

    // Never allow delivering more than what is still pending (also blocks double-submits)
    for (const d of deliveries) {
      const item = order.items.find((i) => i.id === parseInt(d.itemId));
      if (!item) continue;
      const qty = parseInt(d.qtyDelivered);
      const remaining = item.qtyOrdered - item.qtyDelivered;
      if (!(qty > 0) || qty > remaining)
        return res.status(400).json({
          success: false,
          message: `Cannot deliver ${qty} — only ${remaining} left to deliver for this item. Refresh the page.`,
        });
    }

    for (const d of deliveries) {
      const item = order.items.find((i) => i.id === parseInt(d.itemId));
      if (!item) continue;
      const newDelivered = item.qtyDelivered + parseInt(d.qtyDelivered);
      const additionalQty = parseInt(d.qtyDelivered);

      updates.push((tx) =>
        tx.schoolOrderItem.update({
          where: { id: item.id },
          data: { qtyDelivered: newDelivered },
        }),
      );

      inventoryDeductions.push({ bookId: item.bookId, qty: additionalQty });
    }

    // Determine new order status
    const updatedItems = order.items.map((item) => {
      const d = deliveries.find((d) => parseInt(d.itemId) === item.id);
      const delivered = item.qtyDelivered + (d ? parseInt(d.qtyDelivered) : 0);
      return { ...item, qtyDelivered: delivered };
    });
    const allDelivered = updatedItems.every(
      (i) => i.qtyDelivered >= i.qtyOrdered,
    );
    const anyDelivered = updatedItems.some((i) => i.qtyDelivered > 0);
    const newStatus = allDelivered
      ? "DELIVERED"
      : anyDelivered
        ? "PARTIAL"
        : "PENDING";

    await prisma.$transaction(async (tx) => {
      for (const u of updates) await u(tx);
      for (const d of inventoryDeductions) {
        await tx.inventory.update({
          where: { bookId: d.bookId },
          data: { quantity: { decrement: d.qty } },
        });
        // also take it from the selling company's own stock, if one was chosen
        await deductCompanyStock(tx, order.sellingCompanyId, d.bookId, d.qty);
      }
      await tx.schoolOrder.update({ where: { id: orderId }, data: { status: newStatus } });
    });

    res.json({ success: true, message: "Delivery updated", status: newStatus });
  } catch (err) {
    next(err);
  }
});

// PUT /api/school-orders/:id/cancel
router.put("/:id/cancel", async (req, res, next) => {
  try {
    const id = parseInt(req.params.id);
    const done = await prisma.schoolOrder.updateMany({
      where: { id, status: "PENDING" },
      data: { status: "CANCELLED" },
    });
    if (done.count === 0)
      return res
        .status(400)
        .json({ success: false, message: "Only pending orders can be cancelled" });
    const order = await prisma.schoolOrder.findUnique({ where: { id } });
    res.json({ success: true, data: order });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
