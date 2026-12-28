import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNumber,
  IsOptional,
  Max,
  Min,
  registerDecorator,
} from 'class-validator';
import type { LatLng } from '../geo';
import { ROAD_PLACE_KINDS, type RoadPlaceKind } from '../osm';

export const isLatLng = (v: unknown): v is LatLng =>
  Array.isArray(v) &&
  v.length === 2 &&
  v.every((n) => typeof n === 'number' && Number.isFinite(n)) &&
  Math.abs(v[0] as number) <= 85 &&
  Math.abs(v[1] as number) <= 180;

export const IsLatLngEach = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isLatLngEach',
    target: target.constructor,
    propertyName,
    validator: {
      validate: (v: unknown) => Array.isArray(v) && v.every(isLatLng),
      defaultMessage: () => 'line must be a list of [lat, lng]',
    },
  });

export const IsLatLng = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isLatLng',
    target: target.constructor,
    propertyName,
    validator: {
      validate: isLatLng,
      defaultMessage: () => `${propertyName} must be [lat, lng]`,
    },
  });

/** Places near a line (the trip's stops, or a real route). */
export class AlongRouteDto {
  @ApiProperty({ description: 'The line, [lat, lng] in order' })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(2000)
  @IsLatLngEach()
  line: LatLng[];

  @ApiProperty({ description: 'How far from the line, km' })
  @IsNumber()
  @Min(1)
  @Max(50)
  km: number;

  @ApiPropertyOptional({ enum: ROAD_PLACE_KINDS, isArray: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(3)
  @IsIn([...ROAD_PLACE_KINDS], { each: true })
  kinds?: RoadPlaceKind[];
}
