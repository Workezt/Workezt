-- Dotación: catálogo, kit por persona, periodos, entregas y compras (aditivo)

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "group" TEXT NOT NULL DEFAULT 'Superior',
    "sizes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "hasCut" BOOLEAN NOT NULL DEFAULT false,
    "price" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "importAliases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "productId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DotacionItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "EmployeeKitItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "size" TEXT NOT NULL DEFAULT '',
    "cut" TEXT NOT NULL DEFAULT '',
    "qty" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeKitItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionPeriod" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "n" INTEGER NOT NULL,
    "deadline" DATE NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DotacionPeriod_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionPeriodDecision" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "receives" BOOLEAN NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DotacionPeriodDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionDelivery" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "type" TEXT NOT NULL DEFAULT 'DELIVERY',
    "deliveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "note" TEXT NOT NULL DEFAULT '',
    "signatureFileId" TEXT,
    "signedOnPaper" BOOLEAN NOT NULL DEFAULT false,
    "deliveredById" TEXT,
    "warehouseId" TEXT,
    "canceledAt" TIMESTAMP(3),
    "canceledById" TEXT,
    "cancelReason" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DotacionDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionDeliveryLine" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "size" TEXT NOT NULL DEFAULT '',
    "cut" TEXT NOT NULL DEFAULT '',
    "qty" INTEGER NOT NULL DEFAULT 1,
    "returnedSize" TEXT,
    "productId" TEXT,

    CONSTRAINT "DotacionDeliveryLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "DotacionPurchase" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodId" TEXT NOT NULL,
    "purchaseOrderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DotacionPurchase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DotacionItem_organizationId_active_idx" ON "DotacionItem"("organizationId", "active");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DotacionItem_organizationId_name_key" ON "DotacionItem"("organizationId", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "EmployeeKitItem_organizationId_itemId_idx" ON "EmployeeKitItem"("organizationId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "EmployeeKitItem_organizationId_employeeId_itemId_key" ON "EmployeeKitItem"("organizationId", "employeeId", "itemId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DotacionPeriod_organizationId_year_n_key" ON "DotacionPeriod"("organizationId", "year", "n");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DotacionPeriodDecision_organizationId_periodId_employeeId_key" ON "DotacionPeriodDecision"("organizationId", "periodId", "employeeId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DotacionDelivery_organizationId_periodId_employeeId_idx" ON "DotacionDelivery"("organizationId", "periodId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DotacionDelivery_organizationId_number_key" ON "DotacionDelivery"("organizationId", "number");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DotacionDeliveryLine_organizationId_deliveryId_idx" ON "DotacionDeliveryLine"("organizationId", "deliveryId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DotacionPurchase_organizationId_periodId_idx" ON "DotacionPurchase"("organizationId", "periodId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DotacionPurchase_organizationId_purchaseOrderId_key" ON "DotacionPurchase"("organizationId", "purchaseOrderId");
