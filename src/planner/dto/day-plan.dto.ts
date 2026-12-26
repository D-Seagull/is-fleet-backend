import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const PAUSE_HOURS = [9, 11, 24, 45] as const;

export class DayPlanQueryDto {
  @ApiProperty()
  @IsUUID()
  truckId: string;

  @ApiProperty({ example: '2026-12-20' })
  @Matches(DATE)
  date: string;
}

/** One more parking the driver can choose. */
export class ParkingOptionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  coords?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  guarded?: boolean;
}

/** Save (create or replace) the plan of one truck for one day. */
export class SaveDayPlanDto {
  @ApiProperty()
  @IsUUID()
  truckId: string;

  @ApiProperty({ example: '2026-12-20' })
  @Matches(DATE)
  date: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  parkingName?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  parkingAddress?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  parkingCoords?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  parkingGuarded?: boolean;

  /** Parkings to choose from besides the first one. */
  @ApiPropertyOptional({ type: [ParkingOptionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @ValidateNested({ each: true })
  @Type(() => ParkingOptionDto)
  moreParkings?: ParkingOptionDto[];

  @ApiPropertyOptional({ enum: PAUSE_HOURS })
  @IsOptional()
  @IsIn([...PAUSE_HOURS, null])
  pauseHours?: number | null;

  @ApiPropertyOptional({ example: '08:00' })
  @IsOptional()
  @Matches(TIME)
  arrivalTime?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  arrivalStopId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  ref?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  info?: string | null;

  /** When to wake the driver (ISO). The alarm itself is made on send. */
  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  alarmAt?: string | null;
}

/**
 * The plan went out. The driver's wake-up is made here, by the server: the
 * plan's previous alarm is replaced, never an id the client names.
 */
export class MarkDayPlanSentDto {
  /** "YYYY-MM-DDTHH:mm" on the driver's clock; absent / null = no alarm. */
  @ApiPropertyOptional({ example: '2026-12-21T06:00' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  alarmTime?: string | null;

  /** Alarm title in the dispatcher's language ("План на день"). */
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  alarmTitle?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  alarmNote?: string;
}

export class SaveParkingDto {
  @ApiProperty()
  @IsString()
  @MaxLength(120)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  address?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  coords?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  guarded?: boolean;
}

/** Drag a truck into / out of the board's "Запланована" column. */
export class SetScheduledDto {
  @ApiProperty()
  @IsUUID()
  truckId: string;

  /** The board's today ("YYYY-MM-DD", the dispatcher's wall clock). */
  @ApiProperty({ example: '2026-12-20' })
  @Matches(DATE)
  date: string;

  @ApiProperty()
  @IsBoolean()
  scheduled: boolean;
}
