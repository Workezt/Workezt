-- Devoluciones que mueven el inventario (cliente y proveedor) y notas crédito de proveedor: solo aditivo
ALTER TABLE "Bill" ADD COLUMN IF NOT EXISTS "type" TEXT NOT NULL DEFAULT 'IN_INVOICE';
ALTER TABLE "Bill" ADD COLUMN IF NOT EXISTS "refundOfId" TEXT;
ALTER TABLE "SalesOrderLine" ADD COLUMN IF NOT EXISTS "returnedQty" DECIMAL(18,3) NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "StockReturn" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "salesOrderId" TEXT,
    "invoiceId" TEXT,
    "purchaseOrderId" TEXT,
    "billId" TEXT,
    "customerId" TEXT,
    "supplierId" TEXT,
    "partnerName" TEXT NOT NULL,
    "transferId" TEXT,
    "warehouseId" TEXT NOT NULL,
    "locationId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "condition" TEXT NOT NULL DEFAULT 'good',
    "resolution" TEXT NOT NULL DEFAULT 'credit',
    "creditNoteIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "creditStatus" TEXT NOT NULL DEFAULT 'none',
    "creditError" TEXT,
    "nonconformityId" TEXT,
    "costValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "token" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StockReturn_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StockReturnLine" (
    "id" TEXT NOT NULL,
    "returnId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sourceLineId" TEXT NOT NULL,
    "quantity" DECIMAL(18,3) NOT NULL,
    "unitCost" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "unitPrice" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "taxRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "lots" JSONB NOT NULL DEFAULT '[]',
    "creditedQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    CONSTRAINT "StockReturnLine_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BillCreditApplication" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "creditBillId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BillCreditApplication_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "StockReturnLine" ADD COLUMN IF NOT EXISTS "creditedQty" DECIMAL(18,3) NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS "StockReturn_organizationId_salesOrderId_idx" ON "StockReturn"("organizationId", "salesOrderId");
CREATE INDEX IF NOT EXISTS "StockReturn_organizationId_purchaseOrderId_idx" ON "StockReturn"("organizationId", "purchaseOrderId");
CREATE INDEX IF NOT EXISTS "StockReturn_organizationId_kind_createdAt_idx" ON "StockReturn"("organizationId", "kind", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "StockReturn_organizationId_number_key" ON "StockReturn"("organizationId", "number");
CREATE UNIQUE INDEX IF NOT EXISTS "StockReturn_organizationId_token_key" ON "StockReturn"("organizationId", "token");
CREATE INDEX IF NOT EXISTS "StockReturnLine_returnId_idx" ON "StockReturnLine"("returnId");
CREATE INDEX IF NOT EXISTS "BillCreditApplication_organizationId_creditBillId_idx" ON "BillCreditApplication"("organizationId", "creditBillId");
CREATE INDEX IF NOT EXISTS "BillCreditApplication_organizationId_billId_idx" ON "BillCreditApplication"("organizationId", "billId");

DO $$ BEGIN
  ALTER TABLE "StockReturnLine" ADD CONSTRAINT "StockReturnLine_returnId_fkey" FOREIGN KEY ("returnId") REFERENCES "StockReturn"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
