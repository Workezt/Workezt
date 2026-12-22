-- Revisión de Calidad (SGC): reevaluación de registros (riesgos). Solo agrega columnas; no toca datos.
ALTER TABLE "QualityRecord" ADD COLUMN IF NOT EXISTS "supersedesId" TEXT;
ALTER TABLE "QualityRecord" ADD COLUMN IF NOT EXISTS "supersededById" TEXT;
