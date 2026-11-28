import { Module } from '@nestjs/common';
import { RegistryPeriodsModule } from '@/modules/registry/registry-periods.module';
import { RegistryController } from '@/modules/registry/registry.controller';
import { RegistryService } from '@/modules/registry/registry.service';
import { TeacherEarningsModule } from '@/modules/teacher-earnings/teacher-earnings.module';
import { UserPayModule } from '@/modules/users/user-pay.module';
import { GroupFeeModule } from '@/modules/groups/group-fee.module';
import { PaymentsModule } from '@/modules/payments/payments.module';

/** Davlat reestri sahifasi va sozlamasi (`/registry`). */
@Module({
  imports: [
    RegistryPeriodsModule,
    TeacherEarningsModule,
    UserPayModule,
    GroupFeeModule,
    PaymentsModule,
  ],
  controllers: [RegistryController],
  providers: [RegistryService],
})
export class RegistryModule {}
