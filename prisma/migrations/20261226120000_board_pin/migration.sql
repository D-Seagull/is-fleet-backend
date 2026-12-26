-- Planner: each dispatcher's own order of cards in a board column (new table only).
-- CreateTable
CREATE TABLE "BoardPin" (
    "userId" TEXT NOT NULL,
    "truckId" TEXT NOT NULL,
    "column" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "BoardPin_pkey" PRIMARY KEY ("userId","truckId")
);

-- CreateIndex
CREATE INDEX "BoardPin_truckId_idx" ON "BoardPin"("truckId");

-- AddForeignKey
ALTER TABLE "BoardPin" ADD CONSTRAINT "BoardPin_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardPin" ADD CONSTRAINT "BoardPin_truckId_fkey" FOREIGN KEY ("truckId") REFERENCES "Truck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same lockdown as the other tables (see enable_row_level_security); the two
-- earlier planner tables missed it.
ALTER TABLE "BoardPin" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "DayPlan" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SavedParking" ENABLE ROW LEVEL SECURITY;
