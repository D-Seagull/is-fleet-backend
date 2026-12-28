import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Query,
  Res,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { HereMapService, isHereLayer } from './here-map.service';
import { MapTicketGuard } from './map-ticket.service';

/** Pictures of the HERE map for the site, by the ticket from `map-source`. */
@ApiTags('road-places')
@UseGuards(MapTicketGuard)
@Controller('road-places/here')
export class HereTilesController {
  constructor(private here: HereMapService) {}

  /** One picture (a screen takes dozens, hence no limit). */
  @SkipThrottle()
  @Get(':layer/:z/:x/:y')
  async tile(
    @Param('layer') layer: string,
    @Param('z', ParseIntPipe) z: number,
    @Param('x', ParseIntPipe) x: number,
    @Param('y', ParseIntPipe) y: number,
    @Query('sharp') sharp: string | undefined,
    @Query('signs') signs: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!isHereLayer(layer)) throw new NotFoundException('errors.notFound');
    const { image, type, cache } = await this.here.tile(layer, z, x, y, {
      sharp: sharp === '1',
      signs: signs === '1',
    });
    res.setHeader('Cache-Control', cache);
    return new StreamableFile(image, { type });
  }
}
