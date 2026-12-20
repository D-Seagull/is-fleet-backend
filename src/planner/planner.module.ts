import { Module } from '@nestjs/common';
import { PlannerController } from './planner.controller';
import { PlannerService } from './planner.service';
import { DayPlanService } from './day-plan.service';

@Module({
  controllers: [PlannerController],
  providers: [PlannerService, DayPlanService],
})
export class PlannerModule {}
