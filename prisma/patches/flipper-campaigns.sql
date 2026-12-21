-- Flipper y Campañas: columnas nuevas (con valor por defecto o nulas) y consecutivo único por empresa.
-- Idempotente. Aplicar con: prisma db execute --file prisma/patches/flipper-campaigns.sql
BEGIN;
ALTER TABLE "FlipperSettings" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FlipperInternal" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FlipperQuote" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 0;
-- Antes de aplicar en producción, confirmar que no hay consecutivos repetidos (ver reporte).
CREATE UNIQUE INDEX IF NOT EXISTS "FlipperQuote_organizationId_number_key" ON "FlipperQuote"("organizationId", "number");

ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "objective" TEXT;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "plannedBudget" DOUBLE PRECISION;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "plannedCurrency" TEXT;
ALTER TABLE "Campaign" ADD COLUMN IF NOT EXISTS "utmCampaign" TEXT;
COMMIT;
