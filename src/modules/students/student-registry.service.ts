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
    /** Faqat sana o'zgarayotgan bo'lsa ham ruxsat kerak. */
    dateChanged = false,
  ): Promise<void> {
    if (next === undefined || (next === current && !dateChanged)) return;
    // Tasdiqlovchi (`registry.approve`) ham belgini qo'ya oladi.
    if (
      !(await this.roles.userHasPermission(user, [
        STUDENT_REGISTRY_PERMISSION,
        'registry.approve',
      ]))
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

  /** Belgining hozirgi boshlanish kuni (forma uchun). */
  currentFrom(studentId: number, flag: boolean) {
    return this.registryPeriods.currentFrom(studentId, flag);
  }

  /** `from` kunidan beri o'quvchi pul to'lagan oylar — ogohlantirish uchun. */
  async check(studentId: number, from: string) {
    const fromMonth = this.registryPeriods.monthOf(from);
    return {
      from,
      paidMonths: await this.registryPeriods.paidMonths(studentId, fromMonth),
    };
  }

  /**
   * Belgini yozadi va o'zgargan oylarni (o'tgan oylar ham) qayta hisoblaydi;
   * o'zgarmasa — `null`.
   */
  async apply(
    studentId: number,
    next: boolean | undefined,
    actorId: number | null,
    opts: { fromDate?: string | null; includePaidMonths?: boolean } = {},
  ): Promise<StudentRegistryResult | null> {
    if (next === undefined) return null;
    const res = await this.registryPeriods.setStudentFlag(
      studentId,
      next,
      actorId,
      opts,
    );
    if (!res.changed || !res.effectiveFrom) return null;
    await this.payments.recalculateForRegistry(
      [studentId],
      res.recalcFrom ?? undefined,
    );
    return { effectiveFrom: res.effectiveFrom, deferred: res.deferred };
  }
}
