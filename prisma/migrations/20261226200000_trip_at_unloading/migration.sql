-- "On site" now says where: at loading (false) or at unloading (true).
ALTER TABLE "Trip" ADD COLUMN "atUnloading" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TripStatusEvent" ADD COLUMN "atUnloading" BOOLEAN NOT NULL DEFAULT false;

-- Trips that are on site right now: unloading if the load went on in this run
-- (the latest of LOADED / ASSIGNED / ACCEPTED is LOADED).
UPDATE "Trip" t
SET "atUnloading" = true
WHERE t."status" = 'ON_SITE'
  AND (
    SELECT e."toStatus"
    FROM "TripStatusEvent" e
    WHERE e."tripId" = t."id"
      AND e."toStatus" IN ('LOADED', 'ASSIGNED', 'ACCEPTED')
    ORDER BY e."createdAt" DESC
    LIMIT 1
  ) = 'LOADED';
