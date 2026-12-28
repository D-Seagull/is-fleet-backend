-- Where a driver is, sent by their phone on request (new table only).
-- One row per driver: the last position, no history.
-- CreateTable
CREATE TABLE "DriverPosition" (
    "driverId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION,
    "lng" DOUBLE PRECISION,
    "accuracy" DOUBLE PRECISION,
    "takenAt" TIMESTAMP(3),
    "source" TEXT,
    "allowed" TEXT,
    "askedAt" TIMESTAMP(3),
    "askedById" TEXT,

    CONSTRAINT "DriverPosition_pkey" PRIMARY KEY ("driverId")
);

-- AddForeignKey
ALTER TABLE "DriverPosition" ADD CONSTRAINT "DriverPosition_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same lockdown as the other tables (see enable_row_level_security).
ALTER TABLE "DriverPosition" ENABLE ROW LEVEL SECURITY;
