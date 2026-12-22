-- Flujo de documentos controlados: revisor → aprobador, lista de distribución y "leí y entendí" (solo aditivo)
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "readReminderDays" INTEGER NOT NULL DEFAULT 5;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewStage" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewSubmittedAt" TIMESTAMP(3);
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewSubmittedById" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewedById" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "reviewerIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "KnowledgeVersion" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "KnowledgeVersion" ADD COLUMN IF NOT EXISTS "approvedById" TEXT;
ALTER TABLE "KnowledgeVersion" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "KnowledgeVersion" ADD COLUMN IF NOT EXISTS "reviewedById" TEXT;

CREATE TABLE IF NOT EXISTS "KnowledgeFlowEvent" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "actorId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KnowledgeFlowEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "KnowledgeDistribution" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "refId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KnowledgeDistribution_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "KnowledgeReadAck" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "userId" TEXT NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT,
    "userAgent" TEXT,
    CONSTRAINT "KnowledgeReadAck_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "KnowledgeFlowEvent_organizationId_itemId_createdAt_idx" ON "KnowledgeFlowEvent"("organizationId", "itemId", "createdAt");
CREATE INDEX IF NOT EXISTS "KnowledgeDistribution_organizationId_kind_refId_idx" ON "KnowledgeDistribution"("organizationId", "kind", "refId");
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeDistribution_itemId_kind_refId_key" ON "KnowledgeDistribution"("itemId", "kind", "refId");
CREATE INDEX IF NOT EXISTS "KnowledgeReadAck_organizationId_userId_idx" ON "KnowledgeReadAck"("organizationId", "userId");
CREATE UNIQUE INDEX IF NOT EXISTS "KnowledgeReadAck_itemId_version_userId_key" ON "KnowledgeReadAck"("itemId", "version", "userId");

DO $$ BEGIN
  ALTER TABLE "KnowledgeFlowEvent" ADD CONSTRAINT "KnowledgeFlowEvent_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "KnowledgeItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "KnowledgeDistribution" ADD CONSTRAINT "KnowledgeDistribution_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "KnowledgeItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "KnowledgeReadAck" ADD CONSTRAINT "KnowledgeReadAck_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "KnowledgeItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
