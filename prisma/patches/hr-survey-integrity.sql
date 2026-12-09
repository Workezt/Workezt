-- Integridad de Talento humano y Encuestas (8 dic 2026). Idempotente.
-- 1. Un desprendible por colaborador y periodo
CREATE UNIQUE INDEX IF NOT EXISTS "Payslip_employeeId_period_key" ON "Payslip"("employeeId", "period");

-- 2. Un usuario tiene como máximo una ficha por empresa (reemplaza el índice simple)
DROP INDEX IF EXISTS "Employee_organizationId_userId_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "Employee_organizationId_userId_key" ON "Employee"("organizationId", "userId");

-- 3. Quién ya respondió una encuesta interna (no qué respondió)
CREATE TABLE IF NOT EXISTS "SurveyParticipation" (
  "id" TEXT NOT NULL,
  "organizationId" TEXT NOT NULL,
  "surveyId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SurveyParticipation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SurveyParticipation_surveyId_userId_key" ON "SurveyParticipation"("surveyId", "userId");
DO $$ BEGIN
  ALTER TABLE "SurveyParticipation" ADD CONSTRAINT "SurveyParticipation_surveyId_fkey" FOREIGN KEY ("surveyId") REFERENCES "Survey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
-- Quienes ya respondieron con nombre cuentan como participantes
INSERT INTO "SurveyParticipation" ("id", "organizationId", "surveyId", "userId", "createdAt")
SELECT 'sp_' || md5(r."surveyId" || r."respondentUserId"), r."organizationId", r."surveyId", r."respondentUserId", min(r."submittedAt")
FROM "SurveyResponse" r WHERE r."respondentUserId" IS NOT NULL AND r."appraisalId" IS NULL
GROUP BY r."organizationId", r."surveyId", r."respondentUserId"
ON CONFLICT DO NOTHING;

-- 4. Noticias programadas: cuándo se avisó; las ya publicadas cuentan como avisadas
ALTER TABLE "HrAnnouncement" ADD COLUMN IF NOT EXISTS "notifiedAt" TIMESTAMP(3);
UPDATE "HrAnnouncement" SET "notifiedAt" = "createdAt" WHERE "notifiedAt" IS NULL AND ("scheduledAt" IS NULL OR "scheduledAt" <= now());
