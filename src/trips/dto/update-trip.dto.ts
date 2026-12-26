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
} from 'class-validator';
import { TripStatus } from '@prisma/client';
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

export class UpdateStopDto {
  @IsEnum(['LOADING', 'UNLOADING', 'WAYPOINT'])
  type: 'LOADING' | 'UNLOADING' | 'WAYPOINT';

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
