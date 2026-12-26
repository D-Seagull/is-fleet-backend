import { Module } from '@nestjs/common';
import { MapNotesService } from './map-notes.service';
import { RoadPlacesController } from './road-places.controller';
import { RoadPlacesService } from './road-places.service';
import { AddressSearchService } from './address-search.service';
import { SatelliteService } from './satellite.service';
import { SavedPlacesService } from './saved-places.service';
import { RoadPlacesSyncService } from './road-places-sync.service';

import { TruckRouteService } from './truck-route.service';

@Module({
  controllers: [RoadPlacesController],
  providers: [
    MapNotesService,
    RoadPlacesService,
    RoadPlacesSyncService,
    SavedPlacesService,
    TruckRouteService,
    SatelliteService,
    AddressSearchService,
  ],
})
export class RoadPlacesModule {}
