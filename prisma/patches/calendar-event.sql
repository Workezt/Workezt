BEGIN;
CREATE TABLE IF NOT EXISTS public."CalendarEvent" (
  "id" TEXT PRIMARY KEY,
  "organizationId" TEXT NOT NULL,
  "organizerId" TEXT NOT NULL,
  "attendeeIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "title" TEXT NOT NULL,
  "description" TEXT,
  "location" TEXT,
  "day" DATE NOT NULL,
  "startMinute" INTEGER NOT NULL,
  "endMinute" INTEGER NOT NULL,
  "canceledAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CalendarEvent_time_check" CHECK ("startMinute" >= 0 AND "endMinute" <= 1439 AND "startMinute" < "endMinute")
);
CREATE INDEX IF NOT EXISTS "CalendarEvent_organizationId_day_idx" ON public."CalendarEvent" ("organizationId", "day");
ALTER TABLE public."CalendarEvent" ENABLE ROW LEVEL SECURITY;
COMMIT;
