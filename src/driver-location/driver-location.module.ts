import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { DriverLocationController } from './driver-location.controller';
import { DriverLocationService } from './driver-location.service';

@Module({
  imports: [PushModule],
  controllers: [DriverLocationController],
  providers: [DriverLocationService],
})
export class DriverLocationModule {}
