import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  CenterRegistryPeriod,
  RegistryStatePayment,
  StudentRegistryPeriod,
} from '@/modules/registry/entities/registry-periods.entity';
import { RegistryPeriodsService } from '@/modules/registry/registry-periods.service';

/**
 * Reestr tarixi — alohida kichik modul (`GroupFeeModule` kabi): uni
 * `PaymentsModule` (billing), `StudentsModule` (belgi) va `RegistryModule`
 * (sahifa) ishlatadi.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      StudentRegistryPeriod,
      CenterRegistryPeriod,
      RegistryStatePayment,
    ]),
  ],
  providers: [RegistryPeriodsService],
  exports: [RegistryPeriodsService],
})
export class RegistryPeriodsModule {}
