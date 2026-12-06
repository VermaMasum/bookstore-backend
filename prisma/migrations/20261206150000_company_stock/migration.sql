-- Per-company stock breakdown (Inventory.quantity stays the grand total)
CREATE TABLE IF NOT EXISTS "CompanyStock" (
    "id" SERIAL NOT NULL,
    "companyId" INTEGER NOT NULL,
    "bookId" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompanyStock_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "CompanyStock_companyId_bookId_key" ON "CompanyStock"("companyId", "bookId");

ALTER TABLE "CompanyStock" ADD CONSTRAINT "CompanyStock_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CompanyStock" ADD CONSTRAINT "CompanyStock_bookId_fkey" FOREIGN KEY ("bookId") REFERENCES "Book"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Which company is selling (used to deduct that company's stock)
ALTER TABLE "SchoolOrder" ADD COLUMN IF NOT EXISTS "sellingCompanyId" INTEGER;
ALTER TABLE "VendorOrder" ADD COLUMN IF NOT EXISTS "sellingCompanyId" INTEGER;

ALTER TABLE "SchoolOrder" ADD CONSTRAINT "SchoolOrder_sellingCompanyId_fkey" FOREIGN KEY ("sellingCompanyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "VendorOrder" ADD CONSTRAINT "VendorOrder_sellingCompanyId_fkey" FOREIGN KEY ("sellingCompanyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;
