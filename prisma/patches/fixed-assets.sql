-- Activos fijos (prisma/schema/fixed-assets.prisma). Aditivo e idempotente: se puede ejecutar varias veces.
-- Aplicar: node --env-file=.env node_modules/prisma/build/index.js db execute --file prisma/patches/fixed-assets.sql

-- CreateTable
CREATE TABLE IF NOT EXISTS "FixedAssetCategory" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "usefulLifeMonths" INTEGER NOT NULL,
    "assetCode" TEXT NOT NULL,
    "accumCode" TEXT NOT NULL,
    "expenseCode" TEXT NOT NULL,
    "expenseSalesCode" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FixedAsset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "categoryKey" TEXT NOT NULL,
    "acquisitionDate" DATE NOT NULL,
    "inServiceDate" DATE NOT NULL,
    "cost" DECIMAL(18,2) NOT NULL,
    "salvageValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "usefulLifeMonths" INTEGER NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'straight_line',
    "oneMonth" BOOLEAN NOT NULL DEFAULT false,
    "area" TEXT NOT NULL DEFAULT 'admin',
    "location" TEXT NOT NULL DEFAULT '',
    "employeeId" TEXT,
    "supplierId" TEXT,
    "billId" TEXT,
    "serial" TEXT NOT NULL DEFAULT '',
    "costCenter" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "assetAccountId" TEXT NOT NULL,
    "accumAccountId" TEXT NOT NULL,
    "expenseAccountId" TEXT NOT NULL,
    "accumulated" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'active',
    "acquisitionEntryId" TEXT,
    "disposedAt" DATE,
    "disposalReason" TEXT NOT NULL DEFAULT '',
    "disposalProceeds" DECIMAL(18,2),
    "disposalEntryId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FixedAssetDepRun" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "assetCount" INTEGER NOT NULL DEFAULT 0,
    "entryId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FixedAssetDepRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "FixedAssetDepLine" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,

    CONSTRAINT "FixedAssetDepLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FixedAssetCategory_organizationId_key_key" ON "FixedAssetCategory"("organizationId", "key");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FixedAsset_organizationId_status_idx" ON "FixedAsset"("organizationId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FixedAsset_organizationId_categoryKey_idx" ON "FixedAsset"("organizationId", "categoryKey");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FixedAsset_organizationId_code_key" ON "FixedAsset"("organizationId", "code");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FixedAssetDepRun_organizationId_period_key" ON "FixedAssetDepRun"("organizationId", "period");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "FixedAssetDepLine_organizationId_assetId_idx" ON "FixedAssetDepLine"("organizationId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "FixedAssetDepLine_runId_assetId_key" ON "FixedAssetDepLine"("runId", "assetId");

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "FixedAssetDepLine" ADD CONSTRAINT "FixedAssetDepLine_runId_fkey" FOREIGN KEY ("runId") REFERENCES "FixedAssetDepRun"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddForeignKey
DO $$ BEGIN ALTER TABLE "FixedAssetDepLine" ADD CONSTRAINT "FixedAssetDepLine_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "FixedAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

