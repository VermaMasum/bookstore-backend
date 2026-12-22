// Invoice maths shared by "generate from order", "create invoice" and "edit invoice".
//
// pricesIncludeGst = false  -> the rate typed is BEFORE GST; GST is added on top.
// pricesIncludeGst = true   -> the rate typed already contains GST; GST is backed out of it.
const { round2, validateDiscount, effectivePct } = require('./orderTotals')

const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0 }

/**
 * rows: [{ bookTitle, bookClass, publisher, isbn, hsnCode, gstRate, qty, unitPrice }]
 * Returns { itemRows, subtotal, discountTotal, taxAmount, totalAmount, gstRate }
 */
function computeInvoice(rows, { discountPct = 0, pricesIncludeGst = false } = {}) {
  const dp = num(discountPct)
  let subtotal = 0, discountTotal = 0, taxAcc = 0, netAcc = 0
  const itemRows = rows.map(r => {
    const unitPrice = num(r.unitPrice)
    const gross = unitPrice * r.qty
    const disc = gross * dp / 100
    const net = gross - disc                       // what the customer pays for this line before/with GST
    const rate = num(r.gstRate)
    const tax = pricesIncludeGst ? net - net / (1 + rate / 100) : net * rate / 100
    subtotal += gross; discountTotal += disc; taxAcc += tax; netAcc += net
    return { ...r, gstRate: rate, unitPrice, discountPct: dp, amount: round2(net) }
  })
  const taxAmount = round2(taxAcc)
  const totalAmount = pricesIncludeGst ? round2(netAcc) : round2(netAcc + taxAmount)
  return {
    itemRows,
    subtotal: round2(subtotal),
    discountTotal: round2(discountTotal),
    taxAmount,
    totalAmount,
    gstRate: Math.max(0, ...itemRows.map(r => r.gstRate)),
  }
}

/**
 * Validates the items sent by the invoice form and returns clean rows.
 * Returns { error } or { rows }.
 */
function cleanItems(items) {
  if (!Array.isArray(items) || items.length === 0) return { error: 'Add at least one item to the invoice' }
  const rows = []
  for (let n = 0; n < items.length; n++) {
    const i = items[n] || {}
    const title = String(i.bookTitle || '').trim()
    const qty = parseInt(i.qty)
    const unitPrice = parseFloat(i.unitPrice)
    const gstRate = i.gstRate === undefined || i.gstRate === null || i.gstRate === '' ? 0 : parseFloat(i.gstRate)
    const at = `Item ${n + 1}`
    if (!title) return { error: `${at}: item name is required` }
    if (!Number.isInteger(qty) || qty < 1) return { error: `${at} (${title}): quantity must be at least 1` }
    if (!Number.isFinite(unitPrice) || unitPrice < 0) return { error: `${at} (${title}): enter a valid price` }
    if (!Number.isFinite(gstRate) || gstRate < 0 || gstRate > 100) return { error: `${at} (${title}): GST % must be between 0 and 100` }
    rows.push({
      bookTitle: title,
      bookClass: String(i.bookClass || ''),
      publisher: String(i.publisher || ''),
      isbn: String(i.isbn || ''),
      hsnCode: String(i.hsnCode || '').trim() || '4901',
      gstRate, qty, unitPrice,
    })
  }
  return { rows }
}

/**
 * Whole request -> everything needed to save an invoice, or { error }.
 */
function buildFromRequest(body) {
  const { items, discountType, discountValue, pricesIncludeGst } = body
  const cleaned = cleanItems(items)
  if (cleaned.error) return { error: cleaned.error }
  const gross = cleaned.rows.reduce((s, r) => s + r.unitPrice * r.qty, 0)
  const dErr = validateDiscount(discountType, discountValue, gross)
  if (dErr) return { error: dErr }
  const type = String(discountType || 'PERCENT').toUpperCase() === 'FLAT' ? 'FLAT' : 'PERCENT'
  const value = Math.max(0, num(discountValue))
  const includes = pricesIncludeGst === true || pricesIncludeGst === 'true'
  const figures = computeInvoice(cleaned.rows, {
    discountPct: effectivePct(gross, type, value),
    pricesIncludeGst: includes,
  })
  return { ...figures, discountType: type, discountValue: value, pricesIncludeGst: includes }
}

module.exports = { computeInvoice, cleanItems, buildFromRequest }
