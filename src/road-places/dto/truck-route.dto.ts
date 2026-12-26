import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import type { LatLng } from '../geo';
import { IsLatLngEach } from './along-route.dto';

export class TruckRouteDto {
  @ApiProperty({ description: 'The stops, [lat, lng] in order' })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(50)
  @IsLatLngEach()
  points: LatLng[];

  @ApiPropertyOptional({ description: 'Metres' })
  @IsOptional()
  @IsNumber()
  @Min(1.5)
  @Max(5)
  height?: number;

  @ApiPropertyOptional({ description: 'Metres' })
  @IsOptional()
  @IsNumber()
  @Min(4)
  @Max(30)
  length?: number;

  @ApiPropertyOptional({ description: 'Tonnes, loaded' })
  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(70)
  weight?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  avoidFerries?: boolean;
}

export class AddressSearchDto {
  @ApiProperty({ example: 'Wroclaw, Graniczna 8' })
  @IsString()
  @MinLength(2)
  @MaxLength(300)
  text: string;
}
