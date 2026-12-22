-- Invoice: are the entered prices GST-inclusive, and how the discount was typed (so an invoice can be edited later)
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "pricesIncludeGst" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "discountType" TEXT NOT NULL DEFAULT 'PERCENT';
ALTER TABLE "Invoice" ADD COLUMN IF NOT EXISTS "discountValue" DOUBLE PRECISION NOT NULL DEFAULT 0;
