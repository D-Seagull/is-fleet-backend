-- Planner map: what a dispatcher set by hand (route of a trip, truck's position
-- and sizes), so that the web and the phone show the same (new table only).
-- CreateTable
CREATE TABLE "MapNote" (
    "userId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "of" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MapNote_pkey" PRIMARY KEY ("userId","kind","of")
);

-- AddForeignKey
ALTER TABLE "MapNote" ADD CONSTRAINT "MapNote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same lockdown as the other tables (see enable_row_level_security).
ALTER TABLE "MapNote" ENABLE ROW LEVEL SECURITY;
