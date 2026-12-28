import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNumber, IsOptional, Max, Min } from 'class-validator';
import type { LatLng } from '../../road-places/geo';
import { IsLatLng } from '../../road-places/dto/along-route.dto';

/** AUTO = the phone answers by itself, DRIVER = the driver is asked to send it. */
export const ASK_WAYS = ['AUTO', 'DRIVER'] as const;
export type AskWay = (typeof ASK_WAYS)[number];

/** What the phone lets the app do; ALWAYS = also with the app in the background. */
export const ALLOWED = ['ALWAYS', 'IN_USE', 'DENIED'] as const;
export type Allowed = (typeof ALLOWED)[number];

/** What the position was sent for: the two above, or a new trip status. */
export const SOURCES = ['AUTO', 'DRIVER', 'STATUS'] as const;

export class AskPositionDto {
  @ApiProperty({ enum: ASK_WAYS })
  @IsIn(ASK_WAYS)
  way: AskWay;
}

export class SendPositionDto {
  @ApiProperty({ example: [51.2, 14.43] })
  @IsLatLng()
  at: LatLng;

  /** Metres. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1_000_000)
  accuracy?: number;

  /** When the phone found it (ms). */
  @ApiProperty()
  @IsNumber()
  @Min(0)
  time: number;

  @ApiProperty({ enum: SOURCES })
  @IsIn(SOURCES)
  source: (typeof SOURCES)[number];
}

export class AllowedDto {
  @ApiProperty({ enum: ALLOWED })
  @IsIn(ALLOWED)
  allowed: Allowed;
}
