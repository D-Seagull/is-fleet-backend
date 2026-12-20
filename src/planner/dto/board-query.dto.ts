import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, Matches, Max, Min } from 'class-validator';

export class BoardQueryDto {
  /** `my` — trucks I manage (default); `all` — every active truck of the company. */
  @ApiPropertyOptional({ enum: ['my', 'all'], default: 'my' })
  @IsOptional()
  @IsIn(['my', 'all'])
  scope?: 'my' | 'all';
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
