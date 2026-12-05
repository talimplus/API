import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { dayjs } from '@/shared/utils/dayjs';
import { RegistryPeriodsService } from '@/modules/registry/registry-periods.service';
import { TeacherEarningsService } from '@/modules/teacher-earnings/teacher-earnings.service';
import { UserPayService } from '@/modules/users/user-pay.service';
import { GroupFeeService } from '@/modules/groups/group-fee.service';
import { PaymentsService } from '@/modules/payments/payments.service';
import { ValidationException } from '@/common/exceptions/validation.exception';

interface RegistryRow {
  paymentId: number;
  studentId: number;
  firstName: string;
  lastName: string;
  centerId: number;
  groupId: number;
  groupName: string;
  groupMonthlyFee: number;
  lessonsPlanned: number;
  lessonsBillable: number;
  /** Reestrga tushgan darslar (belgi oy o'rtasidan bo'lsa — qismi). */
  registryLessons: number;
  registryAmount: number;
  /** O'quvchining o'z darslari uchun qarzi (oy bo'lingan bo'lsa). */
  amountDue: number;
  amountPaid: number;
  /** Reestr sabab ortiqcha bo'lib qolgan (qaytariladigan) pul. */
  refundedAmount: number;
}

interface TeacherShare {
  teacherId: number;
  name: string;
  percent: number;
  /** Shu o'qituvchiga tegishli qism (foizgacha). */
  base: number;
  share: number;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Davlat reestri hisob-kitobi (faqat o'qiydi, davlat pulini yozishdan tashqari).
 *
 * - o'qituvchiga berilgan = reestr qatorlarining `registryAmount` × o'sha oy
 *   amaldagi o'qituvchi foizi (oy o'rtasida almashgan guruhda darslar bo'yicha
 *   bo'linadi — komissiya bilan bir xil qoida);
 * - foyda = davlat tushirgan pul − o'qituvchilarga berilgan.
 */
@Injectable()
export class RegistryService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly periods: RegistryPeriodsService,
    private readonly teacherEarnings: TeacherEarningsService,
    private readonly userPay: UserPayService,
    private readonly groupFee: GroupFeeService,
    private readonly payments: PaymentsService,
  ) {}

  private normalizeMonth(ym?: string): string {
    if (!ym || !/^\d{4}-\d{2}$/.test(ym.trim())) {
      throw new ValidationException({
        forMonth: 'Oy YYYY-MM ko‘rinishida bo‘lishi kerak',
      });
    }
    const month = `${ym.trim()}-01`;
    if (dayjs(month).isAfter(dayjs(this.periods.currentMonth()))) {
      throw new ValidationException({
        forMonth: 'Kelajak oy uchun kiritib bo‘lmaydi',
      });
    }
    return month;
  }

  private async centersOf(organizationId: number, centerId?: number) {
    const rows: { id: number; name: string; registryEnabled: boolean }[] =
      await this.ds.query(
        `SELECT "id", "name", "registryEnabled" FROM "centers"
          WHERE "organizationId" = $1 AND ($2::int IS NULL OR "id" = $2)
          ORDER BY "isDefault" DESC, "createdAt" ASC`,
        [organizationId, centerId ?? null],
      );
    if (centerId && !rows.length)
      throw new NotFoundException('Filial topilmadi');
    return rows.map((r) => ({
      id: Number(r.id),
      name: r.name,
      registryEnabled: !!r.registryEnabled,
    }));
  }

  // ── Sozlama ────────────────────────────────────────────────────────────

  async getSettings(organizationId: number, centerId?: number) {
    const centers = await this.centersOf(organizationId, centerId);
    const out: {
      centerId: number;
      name: string;
      enabled: boolean;
      flaggedStudents: number;
    }[] = [];
    for (const c of centers) {
      out.push({
        centerId: c.id,
        name: c.name,
        enabled: c.registryEnabled,
        flaggedStudents: (await this.periods.flaggedStudentIds(c.id)).length,
      });
    }
    return { centers: out };
  }

  async setEnabled(
    organizationId: number,
    centerId: number,
    enabled: boolean,
    actorId: number | null,
  ) {
    const [center] = await this.centersOf(organizationId, centerId);
    if (center.registryEnabled === enabled) {
      return { centerId, enabled, affectedStudents: 0, deferredStudents: 0 };
    }
    const { studentIds, deferredStudentIds, inEffectIds } =
      await this.periods.setCenterEnabled(centerId, enabled, actorId);
    await this.payments.recalculateCurrentMonthForRegistry(studentIds);
    return {
      centerId,
      enabled,
      effectiveFrom: this.periods.currentMonth(),
      /** Shu oydan to'lovi o'zgargan o'quvchilar. */
      affectedStudents: inEffectIds.length,
      /** Shu oy pul olingani uchun keyingi oydan reestrga o'tadiganlar. */
      deferredStudents: deferredStudentIds.length,
    };
  }

  // ── Davlat puli ────────────────────────────────────────────────────────

  async setStatePayment(
    organizationId: number,
    dto: {
      centerId: number;
      forMonth: string;
      amount: number | null;
      note?: string | null;
    },
    actorId: number | null,
  ) {
    await this.centersOf(organizationId, dto.centerId);
    const month = this.normalizeMonth(dto.forMonth);
    if (dto.amount === null || dto.amount === undefined) {
      await this.ds.query(
        `DELETE FROM "registry_state_payments" WHERE "centerId" = $1 AND "forMonth" = $2::date`,
        [dto.centerId, month],
      );
      return {
        centerId: dto.centerId,
        forMonth: month.slice(0, 7),
        amount: null,
      };
    }
    if (Number(dto.amount) < 0) {
      throw new ValidationException({ amount: 'Summa manfiy bo‘lolmaydi' });
    }
    await this.ds.query(
      `INSERT INTO "registry_state_payments" ("centerId", "forMonth", "amount", "note", "updatedById")
       VALUES ($1, $2::date, $3, $4, $5)
       ON CONFLICT ("centerId", "forMonth")
       DO UPDATE SET "amount" = EXCLUDED."amount", "note" = EXCLUDED."note",
                     "updatedById" = EXCLUDED."updatedById", "updatedAt" = now()`,
      [dto.centerId, month, dto.amount, dto.note?.trim() || null, actorId],
    );
    return {
      centerId: dto.centerId,
      forMonth: month.slice(0, 7),
      amount: round2(Number(dto.amount)),
    };
  }

  // ── Hisob ──────────────────────────────────────────────────────────────

  private async loadRows(
    centerIds: number[],
    month: string,
  ): Promise<RegistryRow[]> {
    if (!centerIds.length) return [];
    const rows: any[] = await this.ds.query(
      `SELECT p."id" AS "paymentId", p."studentId", s."firstName", s."lastName",
              s."centerId", p."groupId", g."name" AS "groupName",
              g."monthlyFee" AS "groupMonthlyFee",
              p."lessonsPlanned", p."lessonsBillable", p."registryAmount",
              p."registryLessons", p."amountDue", p."amountPaid",
              -- ortiqcha pul: qo'lda qaytarilgan + kredit + boshqa qarzga o'tgan
              (p."refundedAmount" + p."creditAmount" + p."transferredOutAmount") AS "refundedAmount"
         FROM "payments" p
         JOIN "students" s ON s."id" = p."studentId"
         JOIN "groups" g ON g."id" = p."groupId"
        WHERE p."isRegistry" = true AND p."forMonth" = $1::date
          AND s."centerId" = ANY($2::int[])
        ORDER BY s."lastName", s."firstName", g."name"`,
      [month, centerIds],
    );
    return rows.map((r) => ({
      paymentId: Number(r.paymentId),
      studentId: Number(r.studentId),
      firstName: r.firstName,
      lastName: r.lastName,
      centerId: Number(r.centerId),
      groupId: Number(r.groupId),
      groupName: r.groupName,
      groupMonthlyFee: Number(r.groupMonthlyFee ?? 0),
      lessonsPlanned: Number(r.lessonsPlanned ?? 0),
      lessonsBillable: Number(r.lessonsBillable ?? 0),
      registryLessons: Number(r.registryLessons ?? 0),
      registryAmount: Number(r.registryAmount ?? 0),
      amountDue: Number(r.amountDue ?? 0),
      amountPaid: Number(r.amountPaid ?? 0),
      refundedAmount: Number(r.refundedAmount ?? 0),
    }));
  }

  /** Har bir qator uchun o'qituvchi(lar) ulushi. */
  private async teacherSharesFor(rows: RegistryRow[], month: string) {
    const byGroup = new Map<number, RegistryRow[]>();
    for (const r of rows) {
      const list = byGroup.get(r.groupId) ?? [];
      list.push(r);
      byGroup.set(r.groupId, list);
    }
    const fractions = new Map<number, Map<number, number>>(); // paymentId → teacher → fraction
    const teacherIds = new Set<number>();
    for (const [groupId, list] of byGroup) {
      const f = await this.teacherEarnings.teacherFractionsForRows(
        groupId,
        month,
        list.map((r) => r.studentId),
      );
      list.forEach((r, i) => {
        fractions.set(r.paymentId, f[i]);
        for (const t of f[i].keys()) teacherIds.add(t);
      });
    }

    const teachers = new Map<number, { name: string; percent: number }>();
    if (teacherIds.size) {
      const users: any[] = await this.ds.query(
        `SELECT "id", "firstName", "lastName", "salary", "commissionPercentage"
           FROM "users" WHERE "id" = ANY($1::int[])`,
        [[...teacherIds]],
      );
      for (const u of users) {
        const pay = await this.userPay.getForMonth(
          {
            id: Number(u.id),
            salary: Number(u.salary ?? 0),
            commissionPercentage: Number(u.commissionPercentage ?? 0),
          },
          month,
        );
        teachers.set(Number(u.id), {
          name: `${u.firstName ?? ''} ${u.lastName ?? ''}`.trim(),
          percent: Math.max(
            0,
            Math.min(100, Number(pay.commissionPercentage ?? 0)),
          ),
        });
      }
    }

    const shares = new Map<number, TeacherShare[]>();
    for (const r of rows) {
      const list: TeacherShare[] = [];
      for (const [teacherId, fraction] of fractions.get(r.paymentId) ?? []) {
        const t = teachers.get(teacherId);
        if (!t || fraction <= 0) continue;
        list.push({
          teacherId,
          name: t.name,
          percent: t.percent,
          base: round2(r.registryAmount * fraction),
          share: round2(r.registryAmount * fraction * (t.percent / 100)),
        });
      }
      shares.set(r.paymentId, list);
    }
    return shares;
  }

  private async statePayments(centerIds: number[], months: string[]) {
    if (!centerIds.length || !months.length) return [];
    const rows: any[] = await this.ds.query(
      `SELECT "centerId", TO_CHAR("forMonth", 'YYYY-MM-01') AS "forMonth",
              "amount", "note", "updatedAt"
         FROM "registry_state_payments"
        WHERE "centerId" = ANY($1::int[]) AND "forMonth" = ANY($2::date[])`,
      [centerIds, months],
    );
    return rows.map((r) => ({
      centerId: Number(r.centerId),
      forMonth: r.forMonth as string,
      amount: Number(r.amount ?? 0),
      note: (r.note as string | null) ?? null,
      updatedAt: r.updatedAt as Date,
    }));
  }

  private totalsOf(
    rows: RegistryRow[],
    shares: Map<number, TeacherShare[]>,
    state: { amount: number }[],
  ) {
    const teacherShare = round2(
      rows.reduce(
        (sum, r) =>
          sum +
          (shares.get(r.paymentId) ?? []).reduce((a, s) => a + s.share, 0),
        0,
      ),
    );
    const stateAmount = state.length
      ? round2(state.reduce((a, s) => a + s.amount, 0))
      : null;
    return {
      students: new Set(rows.map((r) => r.studentId)).size,
      rows: rows.length,
      registryAmount: round2(rows.reduce((a, r) => a + r.registryAmount, 0)),
      teacherShare,
      stateAmount,
      profit: stateAmount === null ? null : round2(stateAmount - teacherShare),
    };
  }

  /** Oylar ro'yxati (tablar) — reestr birinchi yoqilgan oydan joriy oygacha, har biri jami bilan. */
  async months(organizationId: number, centerId?: number) {
    const centers = await this.centersOf(organizationId, centerId);
    const centerIds = centers.map((c) => c.id);
    const current = this.periods.currentMonth();
    const [first] = centerIds.length
      ? await this.ds.query(
          `SELECT TO_CHAR(MIN("fromMonth"), 'YYYY-MM-01') AS "m"
             FROM "center_registry_periods"
            WHERE "centerId" = ANY($1::int[]) AND "enabled" = true`,
          [centerIds],
        )
      : [];
    // O'quvchi o'tgan sanadan (filial yoqilishidan oldin ham) kiritilgan bo'lishi mumkin.
    const [firstRow] = centerIds.length
      ? await this.ds.query(
          `SELECT TO_CHAR(MIN(p."forMonth"), 'YYYY-MM-01') AS "m"
             FROM "payments" p JOIN "students" s ON s."id" = p."studentId"
            WHERE p."isRegistry" = true AND s."centerId" = ANY($1::int[])`,
          [centerIds],
        )
      : [];
    let cursor = [first?.m, firstRow?.m, current].filter(Boolean).sort()[0];
    // Juda uzun tarix — oxirgi 24 oy.
    const limit = dayjs(current).subtract(23, 'month').format('YYYY-MM-01');
    if (cursor < limit) cursor = limit;
    const months: string[] = [];
    while (cursor <= current) {
      months.push(cursor);
      cursor = dayjs(cursor).add(1, 'month').format('YYYY-MM-01');
    }

    const state = await this.statePayments(centerIds, months);
    const items: any[] = [];
    for (const month of months.reverse()) {
      const rows = await this.loadRows(centerIds, month);
      const shares = await this.teacherSharesFor(rows, month);
      items.push({
        forMonth: month.slice(0, 7),
        ...this.totalsOf(
          rows,
          shares,
          state.filter((s) => s.forMonth === month),
        ),
      });
    }
    return {
      enabled: centers.some((c) => c.registryEnabled),
      months: items,
    };
  }

  /** Bitta oy: jami, filiallar, o'qituvchilar va o'quvchilar. */
  async month(organizationId: number, forMonthYm: string, centerId?: number) {
    const month = this.normalizeMonth(forMonthYm);
    const centers = await this.centersOf(organizationId, centerId);
    const centerIds = centers.map((c) => c.id);
    const rows = await this.loadRows(centerIds, month);
    const shares = await this.teacherSharesFor(rows, month);
    const state = await this.statePayments(centerIds, [month]);

    const centerItems = [];
    for (const c of centers) {
      const own = rows.filter((r) => r.centerId === c.id);
      const ownState = state.filter((s) => s.centerId === c.id);
      centerItems.push({
        centerId: c.id,
        name: c.name,
        enabledNow: c.registryEnabled,
        enabledForMonth: await this.periods.isCenterEnabledForMonth(
          c.id,
          month,
        ),
        note: ownState[0]?.note ?? null,
        stateUpdatedAt: ownState[0]?.updatedAt ?? null,
        ...this.totalsOf(own, shares, ownState),
      });
    }

    const teacherMap = new Map<
      number,
      {
        teacherId: number;
        name: string;
        percent: number;
        students: Set<number>;
        baseAmount: number;
        share: number;
      }
    >();
    const studentItems = [];
    for (const r of rows) {
      const list = shares.get(r.paymentId) ?? [];
      for (const s of list) {
        const t = teacherMap.get(s.teacherId) ?? {
          teacherId: s.teacherId,
          name: s.name,
          percent: s.percent,
          students: new Set<number>(),
          baseAmount: 0,
          share: 0,
        };
        t.students.add(r.studentId);
        t.baseAmount += s.base;
        t.share += s.share;
        teacherMap.set(s.teacherId, t);
      }
      const groupFee = await this.groupFee.resolveFeeForMonth(
        r.groupId,
        month,
        r.groupMonthlyFee,
      );
      studentItems.push({
        paymentId: r.paymentId,
        studentId: r.studentId,
        firstName: r.firstName,
        lastName: r.lastName,
        centerId: r.centerId,
        groupId: r.groupId,
        groupName: r.groupName,
        groupFee: round2(groupFee),
        lessonsPlanned: r.lessonsPlanned,
        lessonsBillable: r.lessonsBillable,
        registryLessons: r.registryLessons,
        registryAmount: round2(r.registryAmount),
        // O'quvchining o'zi: oyning reestrdan tashqari qismi uchun qarz va
        // to'lagani; reestr oyida to'langan ortiqcha pul — `refundedAmount`
        // (qaytarilgan + kredit + boshqa qarzlarga o'tgan).
        amountDue: round2(r.amountDue),
        amountPaid: round2(r.amountPaid),
        refundedAmount: round2(r.refundedAmount),
        teachers: list,
        teacherShare: round2(list.reduce((a, s) => a + s.share, 0)),
      });
    }

    return {
      forMonth: month.slice(0, 7),
      isCurrentMonth: month === this.periods.currentMonth(),
      totals: this.totalsOf(rows, shares, state),
      centers: centerItems,
      teachers: [...teacherMap.values()]
        .map((t) => ({
          teacherId: t.teacherId,
          name: t.name,
          percent: t.percent,
          students: t.students.size,
          baseAmount: round2(t.baseAmount),
          share: round2(t.share),
        }))
        .sort((a, b) => b.share - a.share),
      students: studentItems,
    };
  }
}
