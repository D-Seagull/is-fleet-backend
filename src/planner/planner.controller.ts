import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { PlannerService } from './planner.service';
import { BoardQueryDto } from './dto/board-query.dto';

@ApiTags('planner')
@ApiBearerAuth()
@UseGuards(JwtGuard, RolesGuard)
@Controller('planner')
export class PlannerController {
  constructor(private planner: PlannerService) {}

  /** The dispatcher board: trucks by column (free / loading / unloading / planned). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('board')
  board(@GetUser('id') userId: string, @Query() query: BoardQueryDto) {
    return this.planner.board(userId, query.scope ?? 'my');
  }
}
