-- Batería de riesgo psicosocial (SG-SST): campañas, participantes y respuestas cifradas. Aditivo (solo crea tablas e índices).
-- Generado con prisma migrate diff; ver prisma/schema/sst.prisma y lib/apps/sst/psychosocial.
-- CreateTable
CREATE TABLE IF NOT EXISTS "PsyCampaign" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "instruments" TEXT[] DEFAULT ARRAY['intralaboral', 'extralaboral', 'estres', 'ficha']::TEXT[],
    "psychologistUserId" TEXT,
    "psychologistName" TEXT NOT NULL DEFAULT '',
    "psychologistDoc" TEXT NOT NULL DEFAULT '',
    "psychologistProfession" TEXT NOT NULL DEFAULT 'Psicóloga',
    "psychologistPostgrad" TEXT NOT NULL DEFAULT '',
    "psychologistCard" TEXT NOT NULL DEFAULT '',
    "psychologistLicense" TEXT NOT NULL DEFAULT '',
    "psychologistLicenseDate" TIMESTAMP(3),
    "virtualEnabled" BOOLEAN NOT NULL DEFAULT false,
    "virtualAck" JSONB,
    "minGroupSize" INTEGER NOT NULL DEFAULT 5,
    "consentText" TEXT NOT NULL DEFAULT '',
    "interventionStart" TIMESTAMP(3),
    "companyRisk" JSONB,
    "nextDueDate" TIMESTAMP(3),
    "aggregate" JSONB,
    "closedAt" TIMESTAMP(3),
    "purgedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PsyCampaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PsyParticipant" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "forma" TEXT NOT NULL,
    "formaSuggested" TEXT,
    "area" TEXT,
    "position" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "consent" JSONB,
    "consentAt" TIMESTAMP(3),
    "linkNonce" TEXT NOT NULL,
    "resultEnc" TEXT,
    "notesEnc" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PsyParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PsyResponse" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "participantId" TEXT NOT NULL,
    "instrument" TEXT NOT NULL,
    "dataEnc" TEXT NOT NULL,
    "answered" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "source" TEXT NOT NULL DEFAULT 'worker',
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PsyResponse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PsyCampaign_organizationId_status_idx" ON "PsyCampaign"("organizationId", "status");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PsyCampaign_organizationId_code_key" ON "PsyCampaign"("organizationId", "code");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PsyParticipant_organizationId_employeeId_idx" ON "PsyParticipant"("organizationId", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PsyParticipant_campaignId_employeeId_key" ON "PsyParticipant"("campaignId", "employeeId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PsyResponse_organizationId_campaignId_idx" ON "PsyResponse"("organizationId", "campaignId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PsyResponse_participantId_instrument_key" ON "PsyResponse"("participantId", "instrument");

