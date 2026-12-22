-- Anticipos, legalización de gastos y caja menor: tablas nuevas (aditivo)

-- CreateTable
CREATE TABLE IF NOT EXISTS "EmployeeAdvance" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "requestedOn" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "rejectReason" TEXT NOT NULL DEFAULT '',
    "journalId" TEXT,
    "paidOn" DATE,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeAdvance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ExpenseReport" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "advanceId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "advanceApplied" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "balance" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "settlement" TEXT NOT NULL DEFAULT '',
    "settleJournalId" TEXT,
    "settledOn" DATE,
    "rejectReason" TEXT NOT NULL DEFAULT '',
    "submittedAt" TIMESTAMP(3),
    "submittedById" TEXT,
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExpenseReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ExpenseReportLine" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "spentOn" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "supplierId" TEXT,
    "vendor" TEXT NOT NULL DEFAULT '',
    "vendorNit" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "amount" DECIMAL(18,2) NOT NULL,
    "taxAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "finExpenseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpenseReportLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashFund" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "custodianId" TEXT NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "journalId" TEXT NOT NULL,
    "bankJournalId" TEXT,
    "maxVoucher" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashFund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashVoucher" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "spentOn" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "supplierId" TEXT,
    "vendor" TEXT NOT NULL DEFAULT '',
    "vendorNit" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "amount" DECIMAL(18,2) NOT NULL,
    "taxAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "replenishmentId" TEXT,
    "finExpenseId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashReplenishment" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'submitted',
    "vouchersTotal" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "countDiff" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "bankJournalId" TEXT,
    "rejectReason" TEXT NOT NULL DEFAULT '',
    "approvedAt" TIMESTAMP(3),
    "approvedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashReplenishment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PettyCashCount" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "fundId" TEXT NOT NULL,
    "countedOn" DATE NOT NULL,
    "expected" DECIMAL(18,2) NOT NULL,
    "counted" DECIMAL(18,2) NOT NULL,
    "difference" DECIMAL(18,2) NOT NULL,
    "notes" TEXT NOT NULL DEFAULT '',
    "replenishmentId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PettyCashCount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeAdvance_organizationId_employeeId_status_idx" ON "EmployeeAdvance"("organizationId", "employeeId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeAdvance_organizationId_number_key" ON "EmployeeAdvance"("organizationId", "number");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ExpenseReport_organizationId_employeeId_status_idx" ON "ExpenseReport"("organizationId", "employeeId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ExpenseReport_advanceId_idx" ON "ExpenseReport"("advanceId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ExpenseReport_organizationId_number_key" ON "ExpenseReport"("organizationId", "number");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ExpenseReportLine_reportId_idx" ON "ExpenseReportLine"("reportId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ExpenseReportLine_organizationId_idx" ON "ExpenseReportLine"("organizationId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PettyCashFund_organizationId_active_idx" ON "PettyCashFund"("organizationId", "active");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PettyCashVoucher_organizationId_fundId_status_idx" ON "PettyCashVoucher"("organizationId", "fundId", "status");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PettyCashVoucher_replenishmentId_idx" ON "PettyCashVoucher"("replenishmentId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashVoucher_organizationId_number_key" ON "PettyCashVoucher"("organizationId", "number");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PettyCashReplenishment_organizationId_fundId_status_idx" ON "PettyCashReplenishment"("organizationId", "fundId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PettyCashReplenishment_organizationId_number_key" ON "PettyCashReplenishment"("organizationId", "number");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PettyCashCount_organizationId_fundId_idx" ON "PettyCashCount"("organizationId", "fundId");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ExpenseReportLine_reportId_fkey') THEN
    ALTER TABLE "ExpenseReportLine" ADD CONSTRAINT "ExpenseReportLine_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "ExpenseReport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
