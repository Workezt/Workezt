-- Borradores de formularios DIAN (350, 300, 110, 220) y exógena: solo aditivo
ALTER TABLE "Payslip" ADD COLUMN IF NOT EXISTS "withholdingAmount" DECIMAL(14,2);
ALTER TABLE "TaxDeadline" ADD COLUMN IF NOT EXISTS "filingNumber" TEXT NOT NULL DEFAULT '';
ALTER TABLE "TaxDeadline" ADD COLUMN IF NOT EXISTS "filedAmount" DECIMAL(18,2);
