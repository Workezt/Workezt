-- Reglas por transición (roles, líneas obligatorias, datos que se piden, no aprobar lo propio). Se revierte con:
--   ALTER TABLE public."WorkflowTransition" DROP COLUMN "rules";
--   ALTER TABLE public."Approval" DROP COLUMN "forbidSelf";
BEGIN;
ALTER TABLE public."WorkflowTransition" ADD COLUMN IF NOT EXISTS "rules" JSONB;
ALTER TABLE public."Approval" ADD COLUMN IF NOT EXISTS "forbidSelf" BOOLEAN NOT NULL DEFAULT false;
COMMIT;
