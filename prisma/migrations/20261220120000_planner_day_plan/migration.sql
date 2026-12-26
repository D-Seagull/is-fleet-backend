-- Planner stage 3: the dispatcher's day plan per truck + saved parkings (new tables only).
-- CreateTable
CREATE TABLE "DayPlan" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "truckId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "parkingName" TEXT,
    "parkingAddress" TEXT,
    "parkingCoords" TEXT,
    "parkingGuarded" BOOLEAN NOT NULL DEFAULT false,
    "pauseHours" INTEGER,
    "arrivalTime" TEXT,
    "arrivalStopId" TEXT,
    "ref" TEXT,
    "info" TEXT,
    "alarmAt" TIMESTAMP(3),
    "alarmId" TEXT,
    "sentAt" TIMESTAMP(3),
    "sentById" TEXT,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DayPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedParking" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "coords" TEXT,
    "guarded" BOOLEAN NOT NULL DEFAULT false,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SavedParking_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "DayPlan_companyId_date_idx" ON "DayPlan"("companyId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "DayPlan_truckId_date_key" ON "DayPlan"("truckId", "date");

-- CreateIndex
CREATE UNIQUE INDEX "SavedParking_companyId_name_key" ON "SavedParking"("companyId", "name");

-- AddForeignKey
ALTER TABLE "DayPlan" ADD CONSTRAINT "DayPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DayPlan" ADD CONSTRAINT "DayPlan_truckId_fkey" FOREIGN KEY ("truckId") REFERENCES "Truck"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedParking" ADD CONSTRAINT "SavedParking_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

