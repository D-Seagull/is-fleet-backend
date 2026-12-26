-- Planner: a dispatcher's private note about a truck (new table only).
-- CreateTable
CREATE TABLE "TruckMemo" (
    "userId" TEXT NOT NULL,
    "truckId" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TruckMemo_pkey" PRIMARY KEY ("userId","truckId")
);

-- CreateIndex
CREATE INDEX "TruckMemo_truckId_idx" ON "TruckMemo"("truckId");

-- AddForeignKey
ALTER TABLE "TruckMemo" ADD CONSTRAINT "TruckMemo_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TruckMemo" ADD CONSTRAINT "TruckMemo_truckId_fkey" FOREIGN KEY ("truckId") REFERENCES "Truck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same lockdown as the other tables (see enable_row_level_security).
ALTER TABLE "TruckMemo" ENABLE ROW LEVEL SECURITY;
