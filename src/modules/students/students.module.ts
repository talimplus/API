import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Student } from '@/modules/students/entities/students.entity';
import { Group } from '@/modules/groups/entities/groups.entity';
import { StudentsService } from '@/modules/students/students.service';
import { StudentStartDateService } from '@/modules/students/student-start-date.service';
import { StudentPersonalFeeService } from '@/modules/students/student-personal-fee.service';
import { StudentsController } from './students.controller';
import { GroupFinishController } from './group-finish.controller';
import { RolesModule } from '@/modules/roles/roles.module';
import { StudentAliasController } from './student-alias.controller';
import { CentersModule } from '@/modules/centers/centers.module';
import { UsersModule } from '@/modules/users/users.module';
import { OrganizationsModule } from '@/modules/organizations/organizations.module';
import { GroupsModule } from '@/modules/groups/groups.module';
import { ReferralsModule } from '@/modules/referrals/referrals.module';
import { AttendanceModule } from '@/modules/attendance/attendance.module';
import { PaymentsModule } from '@/modules/payments/payments.module';
import { Referral } from '@/modules/referrals/entities/referal.entity';
import { StudentDiscountPeriod } from '@/modules/students/entities/student-discount-period.entity';
import { Payment } from '@/modules/payments/entities/payment.entity';
import { Center } from '@/modules/centers/entities/centers.entity';
import { Subject } from '@/modules/subjects/entities/subjects.entity';
import { EnrollmentsModule } from '@/modules/enrollments/enrollments.module';
import { StudentBaseDiscountModule } from '@/modules/students/student-base-discount.module';
import { StudentHistoryModule } from '@/modules/student-history/student-history.module';
import { RegistryPeriodsModule } from '@/modules/registry/registry-periods.module';
import { StudentRegistryService } from '@/modules/students/student-registry.service';
import { StudentRegistryRequestsService } from '@/modules/students/student-registry-requests.service';
import { RegistryRequestsController } from './registry-requests.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Student,
      Group,
      StudentDiscountPeriod,
      Referral,
      Payment,
      Center,
      Subject,
    ]),
    CentersModule,
    UsersModule,
    OrganizationsModule,
    EnrollmentsModule,
    StudentBaseDiscountModule,
    StudentHistoryModule,
    RegistryPeriodsModule,
    RolesModule,
    forwardRef(() => GroupsModule),
    forwardRef(() => ReferralsModule),
    forwardRef(() => AttendanceModule),
    forwardRef(() => PaymentsModule),
  ],
  controllers: [
    StudentsController,
    StudentAliasController,
    GroupFinishController,
    RegistryRequestsController,
  ],
  providers: [
    StudentsService,
    StudentStartDateService,
    StudentPersonalFeeService,
    StudentRegistryService,
    StudentRegistryRequestsService,
  ],
  exports: [StudentsService],
})
export class StudentsModule {}
