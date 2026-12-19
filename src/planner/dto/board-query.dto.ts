import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';

export class BoardQueryDto {
  /** `my` — trucks I manage (default); `all` — every active truck of the company. */
  @ApiPropertyOptional({ enum: ['my', 'all'], default: 'my' })
  @IsOptional()
  @IsIn(['my', 'all'])
  scope?: 'my' | 'all';
}
