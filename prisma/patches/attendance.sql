-- Asistencia: turnos, justificaciones, cobertura, cierres y marcas detalladas (aditivo)


-- AlterTable
ALTER TABLE "AttendanceRecord" ADD COLUMN IF NOT EXISTS "checkInAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "checkInGeo" JSONB,
ADD COLUMN IF NOT EXISTS "checkOutAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "checkOutGeo" JSONB,
ADD COLUMN IF NOT EXISTS "earlyMin" INTEGER,
ADD COLUMN IF NOT EXISTS "editReason" TEXT,
ADD COLUMN IF NOT EXISTS "editedById" TEXT,
ADD COLUMN IF NOT EXISTS "lateMin" INTEGER,
ADD COLUMN IF NOT EXISTS "shiftEnd" TEXT,
ADD COLUMN IF NOT EXISTS "shiftStart" TEXT,
ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'MANUAL',
ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE IF NOT EXISTS "AttendanceProfile" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "shiftStart" TEXT,
    "shiftEnd" TEXT,
    "workDays" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6]::INTEGER[],
    "exempt" BOOLEAN NOT NULL DEFAULT false,
    "kioskPinHash" TEXT,
    "kioskPinSetAt" TIMESTAMP(3),
    "kioskFails" INTEGER NOT NULL DEFAULT 0,
    "kioskLockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AttendanceCase" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'FALTA',
    "motive" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "hasSupport" BOOLEAN NOT NULL DEFAULT false,
    "fileId" TEXT,
    "reportedById" TEXT,
    "reportedAt" TIMESTAMP(3),
    "decision" TEXT,
    "decisionNote" TEXT NOT NULL DEFAULT '',
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttendanceCase_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "ShiftCoverage" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "absentEmployeeId" TEXT NOT NULL,
    "replacementId" TEXT NOT NULL,
    "assignedById" TEXT,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ShiftCoverage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AttendanceClose" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "closed" BOOLEAN NOT NULL DEFAULT true,
    "closedById" TEXT,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reopenedById" TEXT,
    "reopenedAt" TIMESTAMP(3),
    "reopenReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "AttendanceClose_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceProfile_organizationId_employeeId_key" ON "AttendanceProfile"("organizationId", "employeeId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AttendanceCase_organizationId_date_idx" ON "AttendanceCase"("organizationId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AttendanceCase_organizationId_decision_idx" ON "AttendanceCase"("organizationId", "decision");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceCase_organizationId_employeeId_date_key" ON "AttendanceCase"("organizationId", "employeeId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ShiftCoverage_organizationId_date_idx" ON "ShiftCoverage"("organizationId", "date");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ShiftCoverage_organizationId_replacementId_date_idx" ON "ShiftCoverage"("organizationId", "replacementId", "date");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ShiftCoverage_organizationId_absentEmployeeId_date_key" ON "ShiftCoverage"("organizationId", "absentEmployeeId", "date");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AttendanceClose_organizationId_period_key" ON "AttendanceClose"("organizationId", "period");
