BEGIN;
ALTER TABLE public."Task" ADD COLUMN IF NOT EXISTS "createdById" TEXT;
ALTER TABLE public."Task" ADD COLUMN IF NOT EXISTS "completedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Task_organizationId_assigneeId_status_idx" ON public."Task" ("organizationId", "assigneeId", "status");
COMMIT;
