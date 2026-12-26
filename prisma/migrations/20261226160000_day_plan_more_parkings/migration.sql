-- More than one parking to choose from in a day plan.
ALTER TABLE "DayPlan" ADD COLUMN "moreParkings" JSONB NOT NULL DEFAULT '[]';
