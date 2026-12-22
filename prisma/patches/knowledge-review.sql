-- Conocimiento / documentos controlados y Sonar (solo agrega). Aplicar con prisma db execute.
-- Revisión pendiente de un documento vigente: los lectores siguen viendo title/body aprobados (ISO 9001 7.5.3).
BEGIN;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "draftTitle" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "draftBody" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "draftChangeNote" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "draftById" TEXT;
ALTER TABLE "KnowledgeItem" ADD COLUMN IF NOT EXISTS "draftAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "KnowledgeItem_organizationId_updatedAt_idx" ON "KnowledgeItem" ("organizationId", "updatedAt");
CREATE INDEX IF NOT EXISTS "KnowledgeItem_organizationId_docCode_idx" ON "KnowledgeItem" ("organizationId", "docCode");
CREATE INDEX IF NOT EXISTS "KnowledgeVersion_itemId_version_idx" ON "KnowledgeVersion" ("itemId", "version");
CREATE INDEX IF NOT EXISTS "SonarSession_organizationId_date_idx" ON "SonarSession" ("organizationId", "date");
CREATE INDEX IF NOT EXISTS "SonarItem_sessionId_idx" ON "SonarItem" ("sessionId");
CREATE INDEX IF NOT EXISTS "SonarItem_organizationId_sessionId_idx" ON "SonarItem" ("organizationId", "sessionId");
COMMIT;
