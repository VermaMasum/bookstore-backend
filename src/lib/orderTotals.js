// Whole-order discount helpers. discountType: 'PERCENT' (0-100) or 'FLAT' (rupee amount).
const round2 = (n) => Math.round(n * 100) / 100;

function normalizeDiscount(type, value) {
  const t = String(type || 'PERCENT').toUpperCase() === 'FLAT' ? 'FLAT' : 'PERCENT';
  const v = parseFloat(value);
  return { type: t, value: Number.isFinite(v) && v > 0 ? v : 0 };
}

// Returns an error message if the discount is not allowed, otherwise null.
function validateDiscount(type, value, subtotal) {
  const { type: t, value: v } = normalizeDiscount(type, value);
  if (v === 0) return null;
  if (t === 'PERCENT' && v > 100) return 'Discount cannot be more than 100%';
  if (t === 'FLAT' && v > subtotal) return 'Discount cannot be more than the order total';
  return null;
}

function discountAmount(subtotal, type, value) {
  const { type: t, value: v } = normalizeDiscount(type, value);
  if (v === 0 || subtotal <= 0) return 0;
  const amt = t === 'FLAT' ? v : (subtotal * v) / 100;
  return round2(Math.min(amt, subtotal));
}

const netTotal = (subtotal, type, value) => round2(subtotal - discountAmount(subtotal, type, value));

// The discount expressed as a percentage of the subtotal (used to build invoices)
const effectivePct = (subtotal, type, value) =>
  subtotal > 0 ? (discountAmount(subtotal, type, value) / subtotal) * 100 : 0;

module.exports = { normalizeDiscount, validateDiscount, discountAmount, netTotal, effectivePct, round2 };
