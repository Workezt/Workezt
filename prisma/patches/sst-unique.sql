-- SG-SST: un consecutivo (INS-0003, ACC-0001…) no se repite dentro de la empresa y el formato.
-- nextCode() ya toma el consecutivo bajo un bloqueo por empresa y formato (pg_advisory_xact_lock); este índice
-- lo garantiza en la base de datos.
-- ANTES DE APLICAR EN PRODUCCIÓN, revisar que no haya duplicados (si devuelve filas, corregirlas primero):
--   SELECT "organizationId", "formKey", "code", count(*) FROM public."SstRecord" GROUP BY 1, 2, 3 HAVING count(*) > 1;
BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS "SstRecord_organizationId_formKey_code_key" ON public."SstRecord" ("organizationId", "formKey", "code");
COMMIT;
