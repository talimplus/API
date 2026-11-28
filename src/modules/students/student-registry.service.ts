import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RegistryPeriodsService } from '@/modules/registry/registry-periods.service';
import { PaymentsService } from '@/modules/payments/payments.service';
import { ValidationException } from '@/common/exceptions/validation.exception';
import { RolesService } from '@/modules/roles/roles.service';
import { CurrentUser } from '@/common/types/current.user';
import { ForbiddenException } from '@nestjs/common';

/** O'quvchiga reestr belgisini qo'yish ruxsati (presetlarda yo'q — default admin). */
export const STUDENT_REGISTRY_PERMISSION = 'students.registry';

export interface StudentRegistryResult {
  /** Belgi kuchga kiradigan oy (YYYY-MM-01). */
  effectiveFrom: string;
  /** Shu oy uchun pul olingani sabab reestr keyingi oydan. */
  deferred: boolean;
}

/**
 * O'quvchi formasidagi reestr belgisi: tekshiruv + tarixga yozish + joriy oy
 * to'lovlarini qayta hisoblash. Qoidalar — `RegistryPeriodsService`.
 */
@Injectable()
export class StudentRegistryService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly registryPeriods: RegistryPeriodsService,
    private readonly roles: RolesService,
    @Inject(forwardRef(() => PaymentsService))
    private readonly payments: PaymentsService,
  ) {}

  /**
   * Belgini o'zgartirish ruxsati va filial sozlamasi. Yuborilmagan yoki
   * hozirgisiga teng qiymat — o'tkaziladi.
   */
  async assertCanSet(
    user: CurrentUser,
    centerId: number | null | undefined,
    next: boolean | undefined,
    current = false,
  ): Promise<void> {
    if (next === undefined || next === current) return;
    if (
      !(await this.roles.userHasPermission(user, [STUDENT_REGISTRY_PERMISSION]))
    ) {
      throw new ForbiddenException(
        'O‘quvchiga davlat reestri belgisini qo‘yishga ruxsatingiz yo‘q',
      );
    }
    if (!next || !centerId) return;
    const [center] = await this.ds.query(
      `SELECT "registryEnabled" FROM "centers" WHERE "id" = $1`,
      [centerId],
    );
    if (!center?.registryEnabled) {
      throw new ValidationException({
        isRegistry:
          'Bu filialda davlat reestri yoqilmagan (Sozlamalar → Reestr)',
      });
    }
  }

  async currentFlag(
    studentId: number,
  ): Promise<{ isRegistry: boolean; centerId: number | null }> {
    const [row] = await this.ds.query(
      `SELECT "isRegistry", "centerId" FROM "students" WHERE "id" = $1`,
      [studentId],
    );
    return {
      isRegistry: !!row?.isRegistry,
      centerId: row?.centerId ? Number(row.centerId) : null,
    };
  }

  /** Belgini yozadi va joriy oyni qayta hisoblaydi; o'zgarmasa — `null`. */
  async apply(
    studentId: number,
    next: boolean | undefined,
    actorId: number | null,
  ): Promise<StudentRegistryResult | null> {
    if (next === undefined) return null;
    const res = await this.registryPeriods.setStudentFlag(
      studentId,
      next,
      actorId,
    );
    if (!res.changed || !res.effectiveFrom) return null;
    if (!res.deferred) {
      await this.payments.recalculateCurrentMonthForRegistry([studentId]);
    }
    return { effectiveFrom: res.effectiveFrom, deferred: res.deferred };
  }
}
