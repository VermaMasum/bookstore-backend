const router = require('express').Router()
const prisma = require('../lib/prisma')
const { effectivePct } = require('../lib/orderTotals')
const { computeInvoice, buildFromRequest } = require('../lib/invoiceCalc')

function fmtNum(n, len) {
  return String(n).padStart(len, '0')
}

function makeInvoiceNo(seq) {
  const d = new Date()
  const yyyy = d.getFullYear()
  const mm = fmtNum(d.getMonth() + 1, 2)
  return `INV-${yyyy}${mm}-${fmtNum(seq, 4)}`
}

// Increment counter atomically and return the next invoice number
async function nextInvoiceNumber() {
  const settings = await prisma.shopSettings.upsert({
    where: { id: 1 },
    update: { lastInvoiceNo: { increment: 1 } },
    create: { id: 1, lastInvoiceNo: 1 },
  })
  return makeInvoiceNo(settings.lastInvoiceNo)
}

const str = (v) => (v === undefined || v === null ? '' : String(v).trim())

// POST /api/invoices/generate
// Body: { orderType, orderId, discountPct?, gstRate?, supplyType?, pricesIncludeGst? }
router.post('/generate', async (req, res, next) => {
  try {
    const { orderType, orderId, discountPct, gstRate, supplyType = 'INTRA', buyerAddressOverride } = req.body
    const pricesIncludeGst = req.body.pricesIncludeGst === true || req.body.pricesIncludeGst === 'true'
    if (!orderType || !orderId) return res.status(400).json({ message: 'orderType and orderId are required' })
    const oid = parseInt(orderId)
    // If the caller does not send a discount, use the order's own discount (converted to a %)
    const useOrderDiscount = discountPct === undefined || discountPct === null || discountPct === ''
    let disc = parseFloat(discountPct || 0)
    // GST is read from each book automatically; a number in the request overrides all items
    const gstOverride = (gstRate === undefined || gstRate === null || gstRate === '') ? null : parseFloat(gstRate)

    const exists = orderType === 'B2B'
      ? await prisma.invoice.findUnique({ where: { vendorOrderId: oid } })
      : await prisma.invoice.findUnique({ where: { schoolOrderId: oid } })
    if (exists) return res.status(400).json({ message: 'Invoice already exists for this order' })

    const isB2B = orderType === 'B2B'
    const order = isB2B
      ? await prisma.vendorOrder.findUnique({
          where: { id: oid },
          include: { company: true, items: { include: { book: { include: { publisher: true } } } } },
        })
      : await prisma.schoolOrder.findUnique({
          where: { id: oid },
          include: { school: true, items: { include: { book: { include: { publisher: true } } } } },
        })
    if (!order) return res.status(404).json({ message: isB2B ? 'Vendor order not found' : 'School order not found' })
    const buyer = isB2B ? order.company : order.school
    const qtyOf = (i) => (isB2B ? i.quantity : i.qtyOrdered)

    if (useOrderDiscount) disc = effectivePct(order.items.reduce((s, i) => s + parseFloat(i.unitPrice) * qtyOf(i), 0), order.discountType, order.discountValue)

    const rows = order.items.map(i => ({
      bookTitle: i.book.title,
      bookClass: i.book.level || '',
      publisher: i.book.publisher?.name || '',
      isbn: i.book.isbn || '',
      hsnCode: i.book.hsnCode || '4901',
      gstRate: gstOverride !== null ? gstOverride : (i.book.gstRate || 0),
      qty: qtyOf(i),
      unitPrice: parseFloat(i.unitPrice),
    }))
    const f = computeInvoice(rows, { discountPct: disc, pricesIncludeGst })
    const invoiceNumber = await nextInvoiceNumber()

    const invoice = await prisma.invoice.create({
      data: {
        invoiceNumber, orderType,
        ...(isB2B ? { vendorOrder: { connect: { id: order.id } } } : { schoolOrder: { connect: { id: order.id } } }),
        buyerName: buyer.name,
        buyerAddress: buyerAddressOverride !== undefined ? buyerAddressOverride : (buyer.address || ''),
        buyerGstin: '',
        buyerPhone: buyer.contact || '',
        buyerEmail: buyer.email || '',
        subtotal: f.subtotal,
        discountTotal: f.discountTotal,
        discountType: 'PERCENT',
        discountValue: Math.round(disc * 10000) / 10000,
        pricesIncludeGst,
        gstRate: f.gstRate,
        supplyType,
        taxAmount: f.taxAmount,
        totalAmount: f.totalAmount,
        notes: order.notes,
        items: { create: f.itemRows },
      },
      include: { items: true },
    })

    res.json({ success: true, data: invoice })
  } catch (e) { next(e) }
})

// Shared by create + edit: the buyer / settings part of the body
function headerFields(body) {
  return {
    buyerName: str(body.buyerName),
    buyerAddress: str(body.buyerAddress),
    buyerGstin: str(body.buyerGstin).toUpperCase(),
    buyerPhone: str(body.buyerPhone),
    buyerEmail: str(body.buyerEmail),
    supplyType: body.supplyType === 'INTER' ? 'INTER' : 'INTRA',
    notes: str(body.notes) || null,
  }
}

function figureFields(f) {
  return {
    subtotal: f.subtotal,
    discountTotal: f.discountTotal,
    discountType: f.discountType,
    discountValue: f.discountValue,
    pricesIncludeGst: f.pricesIncludeGst,
    gstRate: f.gstRate,
    taxAmount: f.taxAmount,
    totalAmount: f.totalAmount,
  }
}

// POST /api/invoices  — create an invoice directly (no order needed)
// Body: { orderType?, buyerName, buyerAddress, buyerGstin, buyerPhone, buyerEmail, supplyType,
//         pricesIncludeGst, discountType, discountValue, notes, items: [{ bookTitle, qty, unitPrice, gstRate, ... }] }
router.post('/', async (req, res, next) => {
  try {
    const head = headerFields(req.body)
    if (!head.buyerName) return res.status(400).json({ message: 'Buyer name is required' })
    const f = buildFromRequest(req.body)
    if (f.error) return res.status(400).json({ message: f.error })

    const invoiceNumber = await nextInvoiceNumber()
    const invoice = await prisma.invoice.create({
      data: {
        invoiceNumber,
        orderType: req.body.orderType === 'B2C' ? 'B2C' : 'B2B',
        ...head,
        ...figureFields(f),
        items: { create: f.itemRows },
      },
      include: { items: true },
    })
    res.json({ success: true, data: invoice })
  } catch (e) { next(e) }
})

// PUT /api/invoices/:id  — edit an invoice (buyer, items, GST mode, discount). Invoice number stays the same.
router.put('/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id)
    const existing = await prisma.invoice.findUnique({ where: { id } })
    if (!existing) return res.status(404).json({ message: 'Invoice not found' })

    const head = headerFields(req.body)
    if (!head.buyerName) return res.status(400).json({ message: 'Buyer name is required' })
    const f = buildFromRequest(req.body)
    if (f.error) return res.status(400).json({ message: f.error })

    // An invoice made from an order keeps its type; a direct invoice can switch between B2B / B2C
    const linked = existing.vendorOrderId || existing.schoolOrderId
    const orderType = linked ? existing.orderType : (req.body.orderType === 'B2C' ? 'B2C' : 'B2B')

    const invoice = await prisma.$transaction(async (tx) => {
      await tx.invoiceItem.deleteMany({ where: { invoiceId: id } })
      return tx.invoice.update({
        where: { id },
        data: { orderType, ...head, ...figureFields(f), items: { create: f.itemRows } },
        include: { items: true },
      })
    })
    res.json({ success: true, data: invoice })
  } catch (e) { next(e) }
})

// GET /api/invoices
router.get('/', async (req, res, next) => {
  try {
    const invoices = await prisma.invoice.findMany({
      include: { items: true },
      orderBy: { createdAt: 'desc' },
    })
    res.json({ success: true, data: invoices })
  } catch (e) { next(e) }
})

// GET /api/invoices/:id  (includes shopSettings for printing)
router.get('/:id', async (req, res, next) => {
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: parseInt(req.params.id) },
      include: { items: true },
    })
    if (!invoice) return res.status(404).json({ message: 'Invoice not found' })

    let shop = await prisma.shopSettings.findUnique({ where: { id: 1 } })
    if (!shop) shop = { shopName: 'My Bookstore', address: '', city: '', state: '', pincode: '', gstin: '', phone: '', email: '', bankName: '', accountNo: '', ifscCode: '' }

    res.json({ success: true, data: { ...invoice, shopSettings: shop } })
  } catch (e) { next(e) }
})

// DELETE /api/invoices/:id
router.delete('/:id', async (req, res, next) => {
  try {
    await prisma.invoice.delete({ where: { id: parseInt(req.params.id) } })
    res.json({ success: true, message: 'Invoice deleted' })
  } catch (e) { next(e) }
})

module.exports = router
