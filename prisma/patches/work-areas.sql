-- Áreas de trabajo: centros dentro de un área, sus personas, horas al día y aviso de carga; y quién hizo cada operación y en qué máquina.
-- Solo agrega columnas: los centros y operaciones que ya existen quedan igual. Se revierte con:
--   ALTER TABLE public."WorkCenter" DROP COLUMN "parentId", DROP COLUMN "memberIds", DROP COLUMN "hoursPerDay", DROP COLUMN "alertDays";
--   ALTER TABLE public."WorkOrder" DROP COLUMN "machineId", DROP COLUMN "operatorId", DROP COLUMN "doneById";
BEGIN;
ALTER TABLE public."WorkCenter" ADD COLUMN IF NOT EXISTS "parentId" TEXT;
ALTER TABLE public."WorkCenter" ADD COLUMN IF NOT EXISTS "memberIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE public."WorkCenter" ADD COLUMN IF NOT EXISTS "hoursPerDay" DECIMAL(4,1) NOT NULL DEFAULT 8;
ALTER TABLE public."WorkCenter" ADD COLUMN IF NOT EXISTS "alertDays" INTEGER;
ALTER TABLE public."WorkOrder" ADD COLUMN IF NOT EXISTS "machineId" TEXT;
ALTER TABLE public."WorkOrder" ADD COLUMN IF NOT EXISTS "operatorId" TEXT;
ALTER TABLE public."WorkOrder" ADD COLUMN IF NOT EXISTS "doneById" TEXT;
COMMIT;
