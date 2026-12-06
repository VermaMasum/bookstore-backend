-- Book: GST rate and HSN code captured when the book is added
ALTER TABLE "Book" ADD COLUMN IF NOT EXISTS "gstRate" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Book" ADD COLUMN IF NOT EXISTS "hsnCode" TEXT NOT NULL DEFAULT '4901';

-- InvoiceItem: per-item GST rate (taken from the book at invoicing time)
ALTER TABLE "InvoiceItem" ADD COLUMN IF NOT EXISTS "gstRate" DOUBLE PRECISION NOT NULL DEFAULT 0;
