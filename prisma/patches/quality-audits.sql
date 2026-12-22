-- Auditorías internas estructuradas (Calidad · ISO 9001 9.2 / ISO 19011): solo aditivo

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAuditProgram" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "objectives" TEXT,
    "scope" TEXT,
    "criteria" TEXT,
    "risks" TEXT,
    "standards" JSONB NOT NULL DEFAULT '["iso9001"]',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditProgram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAuditor" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'internal',
    "userId" TEXT,
    "employeeId" TEXT,
    "email" TEXT,
    "company" TEXT,
    "competence" TEXT,
    "standards" JSONB NOT NULL DEFAULT '["iso9001"]',
    "ownProcessIds" JSONB NOT NULL DEFAULT '[]',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAudit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "programId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "processId" TEXT,
    "area" TEXT,
    "standards" JSONB NOT NULL DEFAULT '["iso9001"]',
    "clauses" JSONB NOT NULL DEFAULT '[]',
    "plannedMonth" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'planned',
    "objective" TEXT,
    "scope" TEXT,
    "criteria" TEXT,
    "startDate" TIMESTAMP(3),
    "endDate" TIMESTAMP(3),
    "leadAuditorId" TEXT,
    "teamIds" JSONB NOT NULL DEFAULT '[]',
    "auditees" TEXT,
    "openingAt" TIMESTAMP(3),
    "openingNotes" TEXT,
    "closingAt" TIMESTAMP(3),
    "closingNotes" TEXT,
    "summary" TEXT,
    "conclusions" TEXT,
    "strengths" TEXT,
    "signatures" JSONB NOT NULL DEFAULT '[]',
    "closedAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAudit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAuditItem" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "clauseKey" TEXT,
    "clause" TEXT,
    "question" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "result" TEXT,
    "evidence" TEXT,
    "fileIds" JSONB NOT NULL DEFAULT '[]',
    "checkedById" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAuditFinding" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "itemId" TEXT,
    "kind" TEXT NOT NULL,
    "severity" TEXT,
    "clause" TEXT,
    "processId" TEXT,
    "description" TEXT NOT NULL,
    "evidence" TEXT,
    "nonconformityId" TEXT,
    "taskId" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditFinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "QualityAuditEvaluation" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "auditId" TEXT NOT NULL,
    "auditorId" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comments" TEXT,
    "evaluatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "QualityAuditEvaluation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QualityAuditProgram_organizationId_year_key" ON "QualityAuditProgram"("organizationId", "year");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAuditor_organizationId_active_idx" ON "QualityAuditor"("organizationId", "active");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAudit_organizationId_programId_idx" ON "QualityAudit"("organizationId", "programId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAudit_organizationId_status_idx" ON "QualityAudit"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QualityAudit_organizationId_code_key" ON "QualityAudit"("organizationId", "code");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAuditItem_organizationId_auditId_position_idx" ON "QualityAuditItem"("organizationId", "auditId", "position");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QualityAuditFinding_itemId_key" ON "QualityAuditFinding"("itemId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QualityAuditFinding_nonconformityId_key" ON "QualityAuditFinding"("nonconformityId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAuditFinding_organizationId_auditId_idx" ON "QualityAuditFinding"("organizationId", "auditId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "QualityAuditEvaluation_organizationId_auditorId_idx" ON "QualityAuditEvaluation"("organizationId", "auditorId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "QualityAuditEvaluation_auditId_auditorId_key" ON "QualityAuditEvaluation"("auditId", "auditorId");

