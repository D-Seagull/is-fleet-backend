-- Requests to a paid service per month: our own stop before the free
-- allowance ends (new table only).
-- CreateTable
CREATE TABLE "MonthlyUsage" (
    "service" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "MonthlyUsage_pkey" PRIMARY KEY ("service","month")
);

-- Same lockdown as the other tables (see enable_row_level_security).
ALTER TABLE "MonthlyUsage" ENABLE ROW LEVEL SECURITY;
