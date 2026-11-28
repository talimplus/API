import { dataSourceOptions } from 'db/data-source';
import { AuditLogsModule } from '@/modules/audit-logs/audit-logs.module';
import { RegistryModule } from '@/modules/registry/registry.module';
import { StudentHistoryModule } from '@/modules/student-history/student-history.module';
import { SubscriptionsModule } from '@/modules/subscriptions/subscriptions.module';
import { OrganizationsModule } from '@/modules/organizations/organizations.module';
import { ReferralsModule } from '@/modules/referrals/referrals.module';
import { BlacklistModule } from '@/modules/blacklist/blacklist.module';
import { StudentsModule } from '@/modules/students/students.module';
import { SubjectsModule } from '@/modules/subjects/subjects.module';
import { PaymentsModule } from '@/modules/payments/payments.module';
import { ExpensesModule } from '@/modules/expenses/expenses.module';
import { CentersModule } from '@/modules/centers/centers.module';
import { LessonsModule } from '@/modules/lessons/lessons.module';
import { GroupsModule } from '@/modules/groups/groups.module';
import { UsersModule } from '@/modules/users/users.module';
import { StaffSalariesModule } from '@/modules/staff-salaries/staff-salaries.module';
import { StaffAttendanceModule } from '@/modules/staff-attendance/staff-attendance.module';
import { HolidaysModule } from '@/modules/holidays/holidays.module';
import { CandidatesModule } from '@/modules/candidates/candidates.module';
import { StatisticsModule } from '@/modules/statistics/statistics.module';
import { LeadsModule } from '@/modules/leads/leads.module';
import { SyllabusModule } from '@/modules/syllabus/syllabus.module';
import { TelegramModule } from '@/modules/telegram/telegram.module';
import { RoomsModule } from './modules/rooms/rooms.module';
import { RolesModule } from '@/modules/roles/roles.module';
import { AuthModule } from '@/modules/auth/auth.module';
import { AccessGuard } from '@/guards/access.guard';
import { JwtAuthGuard } from '@/guards/auth.guard';
import { RolesGuard } from '@/guards/roles.guard';
import { PermissionsGuard } from '@/guards/permissions.guard';
import { ScheduleModule } from '@nestjs/schedule';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Module } from '@nestjs/common';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ConfigModule.forRoot({ isGlobal: true }),
    TypeOrmModule.forRoot(dataSourceOptions),
    AuthModule,
    RolesModule,
    UsersModule,
    StaffSalariesModule,
    StaffAttendanceModule,
    HolidaysModule,
    CandidatesModule,
    CentersModule,
    StudentsModule,
    SubjectsModule,
    GroupsModule,
    PaymentsModule,
    ExpensesModule,
    LessonsModule,
    StudentHistoryModule,
    BlacklistModule,
    SubscriptionsModule,
    OrganizationsModule,
    ReferralsModule,
    RoomsModule,
    StatisticsModule,
    LeadsModule,
    SyllabusModule,
    TelegramModule,
    AuditLogsModule,
    RegistryModule,
    // GroupScheduleModule,
    // AttendanceModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: JwtAuthGuard,
    },
    {
      provide: APP_GUARD,
      useClass: AccessGuard,
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard,
    },
    {
      // Dinamik ruxsatlar: `@RequirePermissions(...)` bo'lgan endpoint'larni tekshiradi
      provide: APP_GUARD,
      useClass: PermissionsGuard,
    },
  ],
  controllers: [],
})
export class AppModule {}
