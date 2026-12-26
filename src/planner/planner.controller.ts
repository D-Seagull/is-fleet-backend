import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { PlannerService } from './planner.service';
import {
  BoardQueryDto,
  CalendarQueryDto,
  SaveTruckMemoDto,
  SetCardOrderDto,
} from './dto/board-query.dto';
import { DayPlanService } from './day-plan.service';
import {
  DayPlanQueryDto,
  MarkDayPlanSentDto,
  SaveDayPlanDto,
  SaveParkingDto,
  SetScheduledDto,
} from './dto/day-plan.dto';

@ApiTags('planner')
@ApiBearerAuth()
@UseGuards(JwtGuard, RolesGuard)
@Controller('planner')
export class PlannerController {
  constructor(
    private planner: PlannerService,
    private dayPlans: DayPlanService,
  ) {}

  /** The dispatcher board: trucks by column (free / loading / unloading / planned). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('board')
  board(@GetUser('id') userId: string, @Query() query: BoardQueryDto) {
    return this.planner.board(userId, query.scope ?? 'my', query.managerId);
  }

  /** My own order of the cards in a column (nobody else sees it). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('card-order')
  setCardOrder(@GetUser('id') userId: string, @Body() dto: SetCardOrderDto) {
    return this.planner.setCardOrder(userId, dto.column, dto.truckIds);
  }

  /** My private note about a truck for a day ('' = none). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('truck-memo')
  truckMemo(@GetUser('id') userId: string, @Query() q: DayPlanQueryDto) {
    return this.planner.truckMemo(userId, q.truckId, q.date);
  }

  /** Write that note (nobody else sees it); empty = remove. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('truck-memo')
  saveTruckMemo(@GetUser('id') userId: string, @Body() dto: SaveTruckMemoDto) {
    return this.planner.saveTruckMemo(
      userId,
      dto.truckId,
      dto.date,
      dto.content,
    );
  }

  /** The calendar plan: trips by day and day-plan state, per truck. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('calendar')
  calendar(@GetUser('id') userId: string, @Query() query: CalendarQueryDto) {
    return this.planner.calendar(
      userId,
      query.scope ?? 'my',
      query.from,
      query.days,
      query.managerId,
    );
  }

  /** A trip's status history (the panel's status strip). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('trips/:tripId/history')
  tripHistory(
    @GetUser('id') userId: string,
    @Param('tripId', ParseUUIDPipe) tripId: string,
  ) {
    return this.planner.tripHistory(userId, tripId);
  }

  /** The plan of one truck for one day, or null. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('day-plan')
  dayPlan(@GetUser('id') userId: string, @Query() q: DayPlanQueryDto) {
    return this.dayPlans.get(userId, q.truckId, q.date);
  }

  /** Create or replace the plan of a truck for a day (draft until sent). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('day-plan')
  saveDayPlan(@GetUser('id') userId: string, @Body() dto: SaveDayPlanDto) {
    return this.dayPlans.save(userId, dto);
  }

  /** Delete the draft of a truck's plan for a day (a sent plan stays). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Delete('day-plan')
  removeDayPlanDraft(
    @GetUser('id') userId: string,
    @Query() q: DayPlanQueryDto,
  ) {
    return this.dayPlans.removeDraft(userId, q.truckId, q.date);
  }

  /** The plan's message went to the driver (sent by the client's chat send). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Patch('day-plan/:id/sent')
  markDayPlanSent(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkDayPlanSentDto,
  ) {
    return this.dayPlans.markSent(userId, id, dto);
  }

  /** Drag a truck into / out of the "Запланована" column. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('scheduled')
  setScheduled(@GetUser('id') userId: string, @Body() dto: SetScheduledDto) {
    return this.dayPlans.setScheduled(
      userId,
      dto.truckId,
      dto.date,
      dto.scheduled,
    );
  }

  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('parkings')
  parkings(@GetUser('id') userId: string) {
    return this.dayPlans.parkings(userId);
  }

  /** Save a parking by name (the same name again updates it). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('parkings')
  saveParking(@GetUser('id') userId: string, @Body() dto: SaveParkingDto) {
    return this.dayPlans.saveParking(userId, dto);
  }

  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Delete('parkings/:id')
  removeParking(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.dayPlans.removeParking(userId, id);
  }
}
