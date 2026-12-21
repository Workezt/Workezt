BEGIN;
-- Intentos fallidos de procesar un evento: desde 5 el cron deja de reintentarlo
ALTER TABLE public."DomainEvent" ADD COLUMN IF NOT EXISTS "attempts" INTEGER NOT NULL DEFAULT 0;
COMMIT;
