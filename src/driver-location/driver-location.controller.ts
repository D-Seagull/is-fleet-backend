import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { DriverLocationService } from './driver-location.service';
import {
  AllowedDto,
  AskPositionDto,
  SendPositionDto,
} from './dto/driver-location.dto';

@ApiTags('driver-location')
@ApiBearerAuth()
@UseGuards(JwtGuard, RolesGuard)
@Controller('driver-location')
export class DriverLocationController {
  constructor(private locations: DriverLocationService) {}

  /** The last known position of the truck's driver. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('trucks/:truckId')
  ofTruck(
    @GetUser('id') userId: string,
    @Param('truckId', ParseUUIDPipe) truckId: string,
  ) {
    return this.locations.ofTruck(userId, truckId);
  }

  /** Ask for a new one; it comes with the next `GET`. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('trucks/:truckId/ask')
  @HttpCode(200)
  ask(
    @GetUser('id') userId: string,
    @Param('truckId', ParseUUIDPipe) truckId: string,
    @Body() dto: AskPositionDto,
  ) {
    return this.locations.ask(userId, truckId, dto.way);
  }

  /** What is kept about me and who asked last. */
  @Roles('DRIVER')
  @Get('me')
  mine(@GetUser('id') driverId: string) {
    return this.locations.mine(driverId);
  }

  @Roles('DRIVER')
  @Post('me')
  @HttpCode(200)
  save(@GetUser('id') driverId: string, @Body() dto: SendPositionDto) {
    return this.locations.save(driverId, dto);
  }

  /** What the phone allows the app: the dispatcher's button depends on it. */
  @Roles('DRIVER')
  @Put('me/allowed')
  setAllowed(@GetUser('id') driverId: string, @Body() dto: AllowedDto) {
    return this.locations.setAllowed(driverId, dto.allowed);
  }
}
