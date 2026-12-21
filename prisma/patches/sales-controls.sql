-- Ventas: controles comerciales (cupo, precio mínimo, descuentos), campos nuevos y anti doble clic.
-- Solo agrega columnas (nulas o con valor por defecto) y un índice único (los NULL no chocan). Idempotente.
BEGIN;

ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "customerPoRef" TEXT;
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "deliveryPlace" TEXT;
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "deliveryTime" TEXT;
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "globalDiscountPct" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "commissionPct" DECIMAL(5,2);
ALTER TABLE "Quote" ADD COLUMN IF NOT EXISTS "approvalReasons" TEXT;

ALTER TABLE "QuoteLine" ADD COLUMN IF NOT EXISTS "listPrice" DECIMAL(18,2);

ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "customerPoRef" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "deliveryPlace" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "deliveryTime" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "globalDiscountPct" DECIMAL(5,2) NOT NULL DEFAULT 0;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "commissionPct" DECIMAL(5,2);
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "approvalReasons" TEXT;
ALTER TABLE "SalesOrder" ADD COLUMN IF NOT EXISTS "clientKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "SalesOrder_organizationId_clientKey_key" ON "SalesOrder"("organizationId", "clientKey");

ALTER TABLE "SalesOrderLine" ADD COLUMN IF NOT EXISTS "listPrice" DECIMAL(18,2);

ALTER TABLE "Pricelist" ADD COLUMN IF NOT EXISTS "validFrom" TIMESTAMP(3);
ALTER TABLE "Pricelist" ADD COLUMN IF NOT EXISTS "validTo" TIMESTAMP(3);

COMMIT;
