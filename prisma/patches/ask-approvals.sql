BEGIN;
-- Aprobaciones: acciones posteriores que fallaron (para avisar y reintentar)
ALTER TABLE public."Approval" ADD COLUMN IF NOT EXISTS "followUpError" TEXT;
ALTER TABLE public."Approval" ADD COLUMN IF NOT EXISTS "followUpAt" TIMESTAMP(3);
ALTER TABLE public."Approval" ADD COLUMN IF NOT EXISTS "followUpFailed" JSONB;
-- Tope de preguntas a la IA: conteos por persona y por empresa
CREATE INDEX IF NOT EXISTS "AuditLog_organizationId_action_createdAt_idx" ON public."AuditLog" ("organizationId", "action", "createdAt");
COMMIT;
