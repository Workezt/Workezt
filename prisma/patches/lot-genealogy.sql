-- Genealogía de lotes en fabricación: lote consumido → lote producido. Solo agrega una tabla; no toca datos.
CREATE TABLE IF NOT EXISTS "LotLink" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "productionOrderId" TEXT NOT NULL,
    "consumeTransferId" TEXT,
    "produceTransferId" TEXT,
    "consumedLotId" TEXT,
    "consumedProductId" TEXT NOT NULL,
    "qty" DECIMAL(18,3) NOT NULL,
    "producedLotId" TEXT,
    "producedProductId" TEXT NOT NULL,
    "producedQty" DECIMAL(18,3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LotLink_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LotLink_organizationId_consumedLotId_idx" ON "LotLink"("organizationId", "consumedLotId");
CREATE INDEX IF NOT EXISTS "LotLink_organizationId_producedLotId_idx" ON "LotLink"("organizationId", "producedLotId");
CREATE INDEX IF NOT EXISTS "LotLink_organizationId_productionOrderId_idx" ON "LotLink"("organizationId", "productionOrderId");
