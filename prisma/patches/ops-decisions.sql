-- Decisiones de Operaciones (idempotente):
-- conductor ligado a su usuario, proveedores archivables y vigencia de precios de proveedor
ALTER TABLE "Driver" ADD COLUMN IF NOT EXISTS "userId" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Driver_organizationId_userId_key" ON "Driver"("organizationId", "userId");
ALTER TABLE "Supplier" ADD COLUMN IF NOT EXISTS "active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "SupplierPrice" ADD COLUMN IF NOT EXISTS "validUntil" TIMESTAMP(3);
