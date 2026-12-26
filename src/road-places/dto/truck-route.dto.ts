import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray } from 'class-validator';
import type { LatLng } from '../geo';
import { IsLatLngEach } from './along-route.dto';

export class TruckRouteDto {
  @ApiProperty({ description: 'The stops, [lat, lng] in order' })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(50)
  @IsLatLngEach()
  points: LatLng[];
}
