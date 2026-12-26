import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

/** Every column a card can be shown in (status columns + marks). */
export const CARD_COLUMNS = [
  'FREE',
  'LOADING',
  'UNLOADING',
  'SCHEDULED',
  'REPAIR',
] as const;

/** The caller's own order of cards in a column, top first; empty = automatic. */
export class SetCardOrderDto {
  @ApiProperty({ enum: CARD_COLUMNS })
  @IsIn(CARD_COLUMNS)
  column: (typeof CARD_COLUMNS)[number];

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMaxSize(1000)
  @ArrayUnique()
  @IsUUID(undefined, { each: true })
  truckIds: string[];
}

/** The caller's private note about a truck for one day; empty = remove it. */
export class SaveTruckMemoDto {
  @ApiProperty()
  @IsUUID()
  truckId: string;

  @ApiProperty({ example: '2026-12-14' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;

  @ApiProperty({ maxLength: 4000 })
  @IsString()
  @MaxLength(4000)
  content: string;
}

export class BoardQueryDto {
  /**
   * `my` — trucks I manage (default); `team` — mine and those of the managers
   * I lead; `all` — every active truck of the company.
   */
  @ApiPropertyOptional({ enum: ['my', 'team', 'all'], default: 'my' })
  @IsOptional()
  @IsIn(['my', 'team', 'all'])
  scope?: 'my' | 'team' | 'all';

  /** Only this manager's trucks, within the scope. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  managerId?: string;
}

/**
 * The calendar plan from `from` ("YYYY-MM-DD"): `days` days, or — without
 * `days` — up to the end of the week of the queue's last day.
 */
export class CalendarQueryDto extends BoardQueryDto {
  @ApiProperty({ example: '2026-12-14' })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 126 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(126)
  days?: number;
}
