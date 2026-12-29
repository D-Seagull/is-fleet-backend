import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  Res,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtGuard } from '../auth/guards/jwt.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { GetUser } from '../auth/decorators/get-user.decorator';
import { AlongRouteDto } from './dto/along-route.dto';
import {
  PositionDto,
  SavePlaceDto,
  UpdatePlaceDto,
} from './dto/save-place.dto';
import {
  MapNotesQueryDto,
  SavePositionNoteDto,
  SaveRouteNoteDto,
  SaveVehicleNoteDto,
} from './dto/map-notes.dto';
import { MapNotesService } from './map-notes.service';
import { findPosition } from './position';
import { RoadPlacesService } from './road-places.service';
import { AddressSearchService } from './address-search.service';
import { AddressSearchDto, TruckRouteDto } from './dto/truck-route.dto';
import { TruckRouteService } from './truck-route.service';
import { HereMapService } from './here-map.service';
import { MapTicketService } from './map-ticket.service';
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
    private here: HereMapService,
    private tickets: MapTicketService,
    private addresses: AddressSearchService,
    private notes: MapNotesService,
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
  async route(@Body() { points, ...options }: TruckRouteDto) {
    return { route: await this.routes.route(points, options) };
  }

  /** Addresses that match the text, best first; coordinates in any writing. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('address')
  @HttpCode(200)
  async address(@Body() dto: AddressSearchDto) {
    const at = await findPosition(dto.text);
    if (at)
      return { found: [{ label: at.map((v) => v.toFixed(5)).join(', '), at }] };
    return { found: await this.addresses.find(dto.text) };
  }

  /** Where a pasted text or Google Maps link points; `at: null` = nowhere. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Post('position')
  @HttpCode(200)
  async position(@Body() dto: PositionDto) {
    return { at: await findPosition(dto.position) };
  }

  /** What I set by hand on the map for this trip and truck (nobody else sees it). */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('map-notes')
  mapNotes(@GetUser('id') userId: string, @Query() q: MapNotesQueryDto) {
    return this.notes.get(userId, q.truck, q.trip);
  }

  /** The route changed by hand; nothing in it = back to the trip's own. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('map-notes/route')
  saveRouteNote(@GetUser('id') userId: string, @Body() dto: SaveRouteNoteDto) {
    return this.notes.saveRoute(userId, dto);
  }

  /** The sizes the truck's road is chosen for. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('map-notes/vehicle')
  saveVehicleNote(
    @GetUser('id') userId: string,
    @Body() dto: SaveVehicleNoteDto,
  ) {
    return this.notes.saveVehicle(userId, dto);
  }

  /** Where the truck is now; `at: null` = forget it. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Put('map-notes/position')
  savePositionNote(
    @GetUser('id') userId: string,
    @Body() dto: SavePositionNoteDto,
  ) {
    return this.notes.savePosition(userId, dto);
  }

  /** Whose map to draw; `here: false` = the free one. `ticket` opens HERE's pictures. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @Get('map-source')
  mapSource() {
    const here = this.here.available();
    return { here, ticket: here ? this.tickets.issue() : null };
  }

  /** Satellite without names: the manager app draws its own over it. */
  @Roles('ADMIN', 'TEAMLEAD', 'MANAGER')
  @SkipThrottle()
  @Get('satellite/:z/:x/:y')
  async satelliteTile(
    @Param('z', ParseIntPipe) z: number,
    @Param('x', ParseIntPipe) x: number,
    @Param('y', ParseIntPipe) y: number,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { image, type, cache } = await this.here.tile('photo', z, x, y);
    res.setHeader('Cache-Control', cache);
    return new StreamableFile(image, { type });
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
