// Per-company stock helpers. Inventory.quantity is the grand total; CompanyStock is a breakdown.
// "Unassigned" stock = Inventory.quantity - sum(CompanyStock). Pass a prisma client or a transaction (tx).

async function addCompanyStock(db, companyId, bookId, qty) {
  if (!companyId || !(qty > 0)) return;
  await db.companyStock.upsert({
    where: { companyId_bookId: { companyId, bookId } },
    update: { quantity: { increment: qty } },
    create: { companyId, bookId, quantity: qty },
  });
}

// Takes up to `qty` from the company's own stock (never below 0). Any remainder was
// effectively sold from unassigned stock, which is still deducted from the grand total.
async function deductCompanyStock(db, companyId, bookId, qty) {
  if (!companyId || !(qty > 0)) return;
  const row = await db.companyStock.findUnique({ where: { companyId_bookId: { companyId, bookId } } });
  if (!row || row.quantity <= 0) return;
  await db.companyStock.update({
    where: { id: row.id },
    data: { quantity: { decrement: Math.min(row.quantity, qty) } },
  });
}

module.exports = { addCompanyStock, deductCompanyStock };
