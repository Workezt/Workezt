-- Conexión de los objetos del Builder con ventas y producción. Se revierte con:
--   ALTER TABLE public."CustomEntity" DROP COLUMN "settings";
BEGIN;
ALTER TABLE public."CustomEntity" ADD COLUMN IF NOT EXISTS "settings" JSONB;
COMMIT;
