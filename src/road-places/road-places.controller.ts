import {
  Body,
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { AlongRouteDto } from './dto/along-route.dto';
import { SavePlaceDto, UpdatePlaceDto } from './dto/save-place.dto';
import { RoadPlacesService } from './road-places.service';
import { TruckRouteDto } from './dto/truck-route.dto';
import { TruckRouteService } from './truck-route.service';
import { SavedPlacesService } from './saved-places.service';

@ApiTags('road-places')
@ApiBearerAuth()
@UseGuards(JwtGuard, RolesGuard)
@Controller('road-places')
export class RoadPlacesController {
  constructor(
    private places: RoadPlacesService,
    private saved: SavedPlacesService,
    private routes: TruckRouteService,
  ) {}

  /** Truck parkings, rest areas and industrial zones near a route. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('along')
  @HttpCode(200)
  along(@Body() dto: AlongRouteDto) {
    return this.places.along(dto);
  }

  /** The truck's road through the stops; `route: null` = not available. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('route')
  @HttpCode(200)
  async route(@Body() dto: TruckRouteDto) {
    return { route: await this.routes.route(dto.points) };
  }

  /** A new parking for the company's list, from the dispatcher or the driver. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER', 'DRIVER')
  @Post('saved')
  save(@GetUser('id') userId: string, @Body() dto: SavePlaceDto) {
    return this.saved.save(userId, dto);
  }

  /** Correct a saved parking: free / paid, industrial zone, guarded. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Patch('saved/:id')
  update(
    @GetUser('id') userId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePlaceDto,
  ) {
    return this.saved.update(userId, id, dto);
  }
}
