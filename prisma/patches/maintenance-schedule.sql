BEGIN;
ALTER TABLE public."MaintenanceOrder" ADD COLUMN IF NOT EXISTS "scheduledAt" TIMESTAMP(3);
ALTER TABLE public."MaintenanceOrder" ADD COLUMN IF NOT EXISTS "repeatDays" INTEGER;
COMMIT;
