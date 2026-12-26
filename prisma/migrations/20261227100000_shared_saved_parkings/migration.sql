-- Confirmed parkings are one list for all companies. "companyId" now only says
-- who added a place (and may delete it); NULL = ours, only an admin deletes it.
ALTER TABLE "SavedParking" ALTER COLUMN "companyId" DROP NOT NULL;

ALTER TABLE "SavedParking" DROP CONSTRAINT "SavedParking_companyId_fkey";
ALTER TABLE "SavedParking" ADD CONSTRAINT "SavedParking_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE SET NULL ON UPDATE CASCADE;
