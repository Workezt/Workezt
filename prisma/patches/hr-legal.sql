-- Ficha legal del colaborador, retiro separado del fin de contrato y desprendible con detalle y borrador (aditivo e idempotente)
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "contractNumber" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "contractEndDate" TIMESTAMP(3);
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "trialEndDate" TIMESTAMP(3);
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "terminationReason" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "integralSalary" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "costCenter" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "sex" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "maritalStatus" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "bloodType" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "nationality" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "birthPlace" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "documentIssueDate" TIMESTAMP(3);
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "documentIssuePlace" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "educationLevel" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "profession" TEXT;
ALTER TABLE "Employee" ADD COLUMN IF NOT EXISTS "dependents" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Payslip" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'PUBLISHED';
ALTER TABLE "Payslip" ADD COLUMN IF NOT EXISTS "publishedAt" TIMESTAMP(3);
ALTER TABLE "Payslip" ADD COLUMN IF NOT EXISTS "lines" JSONB NOT NULL DEFAULT '[]';
-- El fin pactado de un contrato vigente vivía en terminationDate: pasa a su campo (solo para quien no está retirado)
UPDATE "Employee" SET "contractEndDate" = "terminationDate", "terminationDate" = NULL
  WHERE "status" <> 'TERMINATED' AND "terminationDate" IS NOT NULL AND "contractEndDate" IS NULL;
