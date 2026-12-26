import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export const SAVED_KINDS = ['PARKING', 'INDUSTRIAL'] as const;
export type SavedKind = (typeof SAVED_KINDS)[number];

export class UpdatePlaceDto {
  @ApiPropertyOptional({ enum: SAVED_KINDS })
  @IsOptional()
  @IsIn(SAVED_KINDS)
  kind?: SavedKind;

  /** null = not known. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsBoolean()
  fee?: boolean | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  guarded?: boolean;

  /** A comment for the whole company; empty or null = none. */
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class PositionDto {
  /** Coordinates, or a Google Maps link as the phone shares it. */
  @ApiProperty({ example: '48.74, 7.36' })
  @IsString()
  @MaxLength(2000)
  position: string;
}

export class SavePlaceDto extends UpdatePlaceDto {
  /** Coordinates, or a Google Maps link as the phone shares it. */
  @ApiProperty({ example: '48.74, 7.36' })
  @IsString()
  @MaxLength(2000)
  position: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}
