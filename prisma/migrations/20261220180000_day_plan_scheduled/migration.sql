-- Planner: the "Запланована" column flag on a day plan (null = follow the sent plan).
ALTER TABLE "DayPlan" ADD COLUMN "scheduled" BOOLEAN;
