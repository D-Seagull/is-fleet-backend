-- Planner: a private truck note belongs to one day now, not to the truck as a
-- whole. Notes written before go to the day they were last changed.
ALTER TABLE "TruckMemo" ADD COLUMN "date" TEXT;
UPDATE "TruckMemo" SET "date" = to_char("updatedAt", 'YYYY-MM-DD');
ALTER TABLE "TruckMemo" ALTER COLUMN "date" SET NOT NULL;

ALTER TABLE "TruckMemo" DROP CONSTRAINT "TruckMemo_pkey";
ALTER TABLE "TruckMemo" ADD CONSTRAINT "TruckMemo_pkey" PRIMARY KEY ("userId", "truckId", "date");
