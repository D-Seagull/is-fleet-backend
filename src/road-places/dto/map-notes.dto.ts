import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateNested,
  type ValidationArguments,
} from 'class-validator';
import type { LatLng } from '../geo';
import { IsLatLng, isLatLng } from './along-route.dto';

/** Id of a trip or a truck, or "free". */
const KEY = /^[\w-]{1,64}$/;
const MAX_PLACED = 100;

const IsPlaced = () => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isPlaced',
    target: target.constructor,
    propertyName,
    validator: {
      validate: (v: unknown) =>
        !!v &&
        typeof v === 'object' &&
        !Array.isArray(v) &&
        Object.keys(v).length <= MAX_PLACED &&
        Object.entries(v).every(([k, at]) => k.length <= 400 && isLatLng(at)),
      defaultMessage: (a?: ValidationArguments) =>
        `${a?.property} must be [lat, lng] by stop`,
    },
  });

export class MapNotesQueryDto {
  @ApiProperty({ description: 'Truck id, or "free"' })
  @Matches(KEY)
  truck: string;

  @ApiProperty({ description: 'Trip id, or the same as `truck` without one' })
  @Matches(KEY)
  trip: string;
}

/** A point the road has to pass through. */
export class ViaDto {
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  id: string;

  @ApiProperty({ example: [51.2, 14.43] })
  @IsLatLng()
  at: LatLng;

  /** The stop it comes after; "" = before them all. */
  @ApiProperty()
  @IsString()
  @MaxLength(64)
  after: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  label?: string;
}

export class SaveRouteNoteDto {
  @ApiProperty()
  @Matches(KEY)
  trip: string;

  @ApiProperty({ type: [ViaDto] })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ViaDto)
  vias: ViaDto[];

  /** Stops in another order. */
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  order?: string[];

  /** Positions of stops that have none in the trip, by id and by address. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsPlaced()
  placed?: Record<string, LatLng>;
}

export class SaveVehicleNoteDto {
  @ApiProperty()
  @Matches(KEY)
  truck: string;

  @ApiProperty({ description: 'Metres' })
  @IsNumber()
  @Min(1.5)
  @Max(5)
  height: number;

  @ApiProperty({ description: 'Metres' })
  @IsNumber()
  @Min(4)
  @Max(30)
  length: number;

  @ApiProperty({ description: 'Tonnes, loaded' })
  @IsNumber()
  @Min(1)
  @Max(70)
  weight: number;

  @ApiProperty()
  @IsBoolean()
  avoidFerries: boolean;
}

export class SavePositionNoteDto {
  @ApiProperty()
  @Matches(KEY)
  truck: string;

  @ApiPropertyOptional({ nullable: true, example: [51.2, 14.43] })
  @IsOptional()
  @IsLatLng()
  at?: LatLng | null;

  /** When it was entered (ms). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  time?: number;

  /** The stop the truck goes to; null = not chosen. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  next?: string | null;
}
