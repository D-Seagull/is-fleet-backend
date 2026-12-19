-- Planner, stage 2: parking and crossing stops, overnight windows, trip conditions.
-- Additive only: new enum values, a nullable column, an array column with a default.

-- AlterEnum
ALTER TYPE "StopType" ADD VALUE 'PARKING';
ALTER TYPE "StopType" ADD VALUE 'CROSSING';

-- AlterTable
ALTER TABLE "TripStop" ADD COLUMN "windowEndDate" TEXT;

-- AlterTable
ALTER TABLE "Trip" ADD COLUMN "conditions" TEXT[] DEFAULT ARRAY[]::TEXT[];
