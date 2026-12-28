import { Module } from '@nestjs/common';
import { MapNotesService } from './map-notes.service';
import { RoadPlacesController } from './road-places.controller';
import { RoadPlacesService } from './road-places.service';
import { AddressSearchService } from './address-search.service';
import { HereMapService } from './here-map.service';
import { HereTilesController } from './here-tiles.controller';
import { MapTicketService } from './map-ticket.service';
import { HereQuotaService } from './here-quota.service';
import { SavedPlacesService } from './saved-places.service';
import { RoadPlacesSyncService } from './road-places-sync.service';

import { TruckRouteService } from './truck-route.service';

@Module({
  controllers: [RoadPlacesController, HereTilesController],
  providers: [
    MapNotesService,
    RoadPlacesService,
    RoadPlacesSyncService,
    SavedPlacesService,
    TruckRouteService,
    HereMapService,
    HereQuotaService,
    MapTicketService,
    AddressSearchService,
  ],
})
export class RoadPlacesModule {}
