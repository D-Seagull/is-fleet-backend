import {
  IsBoolean,
  IsEnum,
  IsOptional,
  IsNotEmpty,
  ValidateIf,
  IsArray,
  ValidateNested,
  IsString,
  IsInt,
  Matches,
  IsIn,
  Max,
  Min,
} from 'class-validator';
import { TripStatus } from '@prisma/client';
import {
  STOP_TYPES,
  TRIP_CONDITIONS,
  type StopTypeKey,
  type TripCondition,
} from '../trip-conditions';
import { Transform, Type } from 'class-transformer';
import { trimOrderNumber } from 'src/common/utils/order-number';

/** Driver's answer to "Are we heading to loading?". */
export class DepartAnswerDto {
  @IsBoolean()
  depart: boolean;
}

export class AssignTripDto {
  @IsString()
  driverId: string;
}

export class AssignManagerDto {
  @IsString()
  managerId: string;
}

/** Що робити, якщо на цільовій машині вже є активний рейс. */
export type TruckConflictStrategy = 'SWAP' | 'COMPLETE_OTHER' | 'REASSIGN';

export class AssignTruckDto {
  @IsString()
  truckId: string;

  // Без стратегії сервер відмовляє з 409 і описом конфлікту — клієнт показує
  // вибір: помінятись рейсами, завершити зустрічний чи переназначити його на
  // третю машину.
  @IsOptional()
  @IsEnum(['SWAP', 'COMPLETE_OTHER', 'REASSIGN'])
  onConflict?: TruckConflictStrategy;

  // Третя машина для зустрічного рейсу — лише для onConflict = REASSIGN.
  @ValidateIf((o: AssignTruckDto) => o.onConflict === 'REASSIGN')
  @IsString()
  @IsNotEmpty()
  reassignToTruckId?: string;
}

/** The planner calendar: move the trip's dates by whole days. */
export class ShiftTripDatesDto {
  @IsInt()
  @Min(-366)
  @Max(366)
  days: number;
}

export class UpdateStopDto {
  @IsIn(STOP_TYPES)
  type: StopTypeKey;

  @IsInt()
  @IsOptional()
  order?: number;

  // мітка для проміжного пункту (WAYPOINT), напр. "Кастомс"
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  address?: string;

  @IsString()
  @IsOptional()
  ref?: string;

  @IsString()
  @IsOptional()
  coords?: string;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  windowDate?: string;

  @IsOptional()
  @Matches(/^\d{2}:\d{2}$/)
  windowStart?: string;

  @IsOptional()
  @Matches(/^\d{2}:\d{2}$/)
  windowEnd?: string;

  // Кінцева дата, коли вікно йде через ніч (паркінг); без неї — той самий день.
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  windowEndDate?: string;
}

export class UpdateTripDto {
  @IsEnum(TripStatus)
  @IsOptional()
  status?: TripStatus;

  /** With status ON_SITE: at unloading (true) or at loading (false). Older
   *  apps don't send it — the server works it out. */
  @IsBoolean()
  @IsOptional()
  atUnloading?: boolean;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  notes?: string;

  // Умови рейсу (ADR, TEMPERATURE …) — ключі з TRIP_CONDITIONS.
  @IsArray()
  @IsIn(TRIP_CONDITIONS, { each: true })
  @IsOptional()
  conditions?: TripCondition[];

  @Transform(trimOrderNumber)
  @IsString()
  @IsOptional()
  orderNumber?: string;

  // replaces all stops on update
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UpdateStopDto)
  @IsOptional()
  stops?: UpdateStopDto[];
}
