BEGIN;
ALTER TABLE public."Product" ADD COLUMN IF NOT EXISTS "barcode" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Product_organizationId_barcode_key" ON public."Product" ("organizationId", "barcode");
COMMIT;
