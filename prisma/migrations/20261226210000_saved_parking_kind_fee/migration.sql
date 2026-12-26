-- A saved place is a parking or an industrial zone, free, paid or not known.
ALTER TABLE "SavedParking" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'PARKING';
ALTER TABLE "SavedParking" ADD COLUMN "fee" BOOLEAN;
