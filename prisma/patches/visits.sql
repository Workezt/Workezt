-- Visitas y accesos: tablas nuevas (solo agrega). Aplicar con prisma db execute y luego npm run db:rls:workezt.
BEGIN;
CREATE TABLE IF NOT EXISTS "VisitSite" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "points" TEXT[],
    "operatorIds" TEXT[],
    "capacity" INTEGER,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VisitSite_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Visitor" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "docType" TEXT NOT NULL DEFAULT 'CC',
    "docNumber" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "company" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "eps" TEXT,
    "arl" TEXT,
    "plate" TEXT,
    "relation" TEXT NOT NULL DEFAULT 'Visitante',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "statusHistory" JSONB NOT NULL DEFAULT '[]',
    "permits" JSONB NOT NULL DEFAULT '[]',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Visitor_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "Visit" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "visitorId" TEXT,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "docType" TEXT,
    "docNumber" TEXT,
    "company" TEXT,
    "plate" TEXT,
    "departmentId" TEXT,
    "hostId" TEXT NOT NULL,
    "substituteId" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "durationMin" INTEGER NOT NULL DEFAULT 60,
    "reason" TEXT NOT NULL,
    "priority" TEXT NOT NULL DEFAULT 'MEDIA',
    "escort" BOOLEAN NOT NULL DEFAULT false,
    "requireEpsArl" BOOLEAN NOT NULL DEFAULT false,
    "entryPolicy" TEXT NOT NULL DEFAULT 'IMMEDIATE',
    "hostPolicy" TEXT NOT NULL DEFAULT 'IMMEDIATE',
    "recommendation" TEXT,
    "expectedEquipment" TEXT,
    "origin" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "approvals" JSONB NOT NULL DEFAULT '{}',
    "passes" JSONB NOT NULL DEFAULT '[]',
    "equipment" JSONB NOT NULL DEFAULT '[]',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "notes" JSONB NOT NULL DEFAULT '[]',
    "events" JSONB NOT NULL DEFAULT '[]',
    "arrivedAt" TIMESTAMP(3),
    "arrivalPoint" TEXT,
    "receivedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "exitAt" TIMESTAMP(3),
    "exitNote" TEXT,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "noShowAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Visit_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "VisitSite_organizationId_idx" ON "VisitSite"("organizationId");

CREATE INDEX IF NOT EXISTS "Visitor_organizationId_lastName_idx" ON "Visitor"("organizationId", "lastName");

CREATE UNIQUE INDEX IF NOT EXISTS "Visitor_organizationId_docType_docNumber_key" ON "Visitor"("organizationId", "docType", "docNumber");

CREATE INDEX IF NOT EXISTS "Visit_organizationId_scheduledAt_idx" ON "Visit"("organizationId", "scheduledAt");

CREATE INDEX IF NOT EXISTS "Visit_organizationId_status_idx" ON "Visit"("organizationId", "status");

CREATE INDEX IF NOT EXISTS "Visit_organizationId_visitorId_idx" ON "Visit"("organizationId", "visitorId");

CREATE UNIQUE INDEX IF NOT EXISTS "Visit_organizationId_code_key" ON "Visit"("organizationId", "code");

DO $$ BEGIN ALTER TABLE "Visit" ADD CONSTRAINT "Visit_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "VisitSite"("id") ON DELETE RESTRICT ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "Visit" ADD CONSTRAINT "Visit_visitorId_fkey" FOREIGN KEY ("visitorId") REFERENCES "Visitor"("id") ON DELETE SET NULL ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMIT;
