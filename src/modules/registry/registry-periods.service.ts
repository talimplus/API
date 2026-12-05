import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DEFAULT_TIMEZONE } from '@/modules/groups/group-fee.service';
import { dayjs } from '@/shared/utils/dayjs';

export interface RegistryPeriod {
  /** O'quvchi: YYYY-MM-DD (istalgan kun); filial: YYYY-MM-01. */
  from: string;
  value: boolean;
}

/** `from <= key` ga mos eng oxirgi qator; bo'lmasa — `false`. */
export function pickRegistryValue(
  periods: RegistryPeriod[],
  key: string,
): boolean {
  let picked = false;
  for (const p of periods) {
    if (p.from <= key) picked = p.value;
    else break;
  }
  return picked;
}

/**
 * Filial sozlamasi: birinchi yozuvdan OLDINGI oylar birinchi yozuv qiymatini
 * oladi (birinchi yozuv — har doim "yoqildi"). Shuning uchun noyabrda yoqilgan
 * filialda o'quvchini oktabrdan reestrga kiritish mumkin; o'chirilgan davrlar
 * esa o'chirilganicha qoladi.
 */
export function pickCenterValue(
  periods: RegistryPeriod[],
  month: string,
): boolean {
  if (!periods.length) return false;
  if (month < periods[0].from) return periods[0].value;
  return pickRegistryValue(periods, month);
}

export interface RegistryPaidMonth {
  forMonth: string; // YYYY-MM-01
  /** O'quvchi shu oy uchun to'lagan pul (tasdiqlangan + tasdiqlanmagan chek). */
  amount: number;
}

export interface SetStudentFlagResult {
  changed: boolean;
  /** Belgi kuchga kiradigan kun (YYYY-MM-DD). */
  effectiveFrom: string | null;
  /** Pul to'langan oylar reestrga kiritilmadi — reestr keyingi oydan. */
  deferred: boolean;
  /** Qayta hisoblash shu oydan boshlanadi (YYYY-MM-01). */
  recalcFrom: string | null;
}

const CACHE_TTL_MS = 15_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Davlat reestri — ikki tarix:
 * - filial sozlamasi (`center_registry_periods`, oy aniqligida);
 * - o'quvchi belgisi (`student_registry_periods`, KUN aniqligida).
 * Dars kuni reestr bo'yicha = filial shu oy yoqilgan VA belgi shu kun `true`.
 * Oy o'rtasidan boshlansa oy darslar soni bo'yicha bo'linadi: oldingi darslar
 * uchun o'quvchi to'laydi, qolganini davlat qoplaydi.
 *
 * BIZNES QOIDA (2026-11-29, markaz egasi):
 * - belgi tanlangan KUNDAN qo'yiladi (o'tgan sana ham bo'lishi mumkin);
 * - o'sha oy(lar) uchun o'quvchi pul to'lagan bo'lsa — admin so'raladi:
 *   "ha" → shu oy ham reestrda, to'langan pul ortiqcha bo'lib qoladi
 *   (`creditAmount` → o'quvchining boshqa qarzlariga / keyingi oylarga;
 *   avtomatik qaytarilmaydi, `payments/paid-money.ts`);
 *   "yo'q" → pul to'langan oylar oddiy holicha, reestr keyingi oydan;
 * - belgi olib tashlansa — tanlangan kundan;
 * - o'qituvchi ulushi o'sha oy oyligiga qo'shiladi;
 * - filialda o'chirilganda belgilar saqlanadi (shu oydan to'lov oddiy).
 *
 * Modul hech kimga bog'lanmaydi (xom SQL) — `PaymentsModule` va
 * `StudentsModule` uni `forwardRef`siz import qiladi.
 */
@Injectable()
export class RegistryPeriodsService {
  private studentCache = new Map<number, { at: number; v: RegistryPeriod[] }>();
  private centerCache = new Map<number, { at: number; v: RegistryPeriod[] }>();

  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  currentMonth(): string {
    return dayjs().tz(DEFAULT_TIMEZONE).startOf('month').format('YYYY-MM-01');
  }

  today(): string {
    return dayjs().tz(DEFAULT_TIMEZONE).format('YYYY-MM-DD');
  }

  nextMonth(month = this.currentMonth()): string {
    return dayjs(month).add(1, 'month').format('YYYY-MM-01');
  }

  monthOf(date: string): string {
    return `${date.slice(0, 7)}-01`;
  }

  clearCache() {
    this.studentCache.clear();
    this.centerCache.clear();
  }

  async studentPeriods(studentId: number): Promise<RegistryPeriod[]> {
    const hit = this.studentCache.get(studentId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.v;
    const rows: { from: string; value: boolean }[] = await this.ds.query(
      `SELECT TO_CHAR("fromDate", 'YYYY-MM-DD') AS "from", "isRegistry" AS "value"
         FROM "student_registry_periods" WHERE "studentId" = $1
        ORDER BY "fromDate" ASC`,
      [studentId],
    );
    const v = rows.map((r) => ({ from: r.from, value: !!r.value }));
    this.studentCache.set(studentId, { at: Date.now(), v });
    return v;
  }

  async centerPeriods(centerId: number): Promise<RegistryPeriod[]> {
    const hit = this.centerCache.get(centerId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.v;
    const rows: { from: string; value: boolean }[] = await this.ds.query(
      `SELECT TO_CHAR("fromMonth", 'YYYY-MM-01') AS "from", "enabled" AS "value"
         FROM "center_registry_periods" WHERE "centerId" = $1
        ORDER BY "fromMonth" ASC`,
      [centerId],
    );
    const v = rows.map((r) => ({ from: r.from, value: !!r.value }));
    this.centerCache.set(centerId, { at: Date.now(), v });
    return v;
  }

  async isCenterEnabledForMonth(centerId: number, forMonth: string) {
    return pickCenterValue(await this.centerPeriods(centerId), forMonth);
  }

  /**
   * Shu oyning qaysi dars kunlari reestrda: tekshiruvchi funksiya yoki
   * `null` (oyning birorta kuni ham reestrda emas).
   */
  async registryDayChecker(
    studentId: number,
    centerId: number | null | undefined,
    forMonth: string,
  ): Promise<((date: string) => boolean) | null> {
    if (!centerId) return null;
    if (!(await this.isCenterEnabledForMonth(centerId, forMonth))) return null;
    const periods = await this.studentPeriods(studentId);
    const monthEnd = dayjs(forMonth).endOf('month').format('YYYY-MM-DD');
    const any =
      pickRegistryValue(periods, forMonth.slice(0, 10)) ||
      periods.some((p) => p.value && p.from > forMonth && p.from <= monthEnd);
    if (!any) return null;
    return (date: string) => pickRegistryValue(periods, date);
  }

  /** Bugun o'quvchi reestrdami (filial sozlamasi + belgi tarixi). */
  async isRegistryOnDate(
    studentId: number,
    centerId: number | null | undefined,
    date = this.today(),
  ): Promise<boolean> {
    if (!centerId) return false;
    if (!(await this.isCenterEnabledForMonth(centerId, this.monthOf(date)))) {
      return false;
    }
    return pickRegistryValue(await this.studentPeriods(studentId), date);
  }

  /** Belgining hozirgi boshlanish kuni (oxirgi tarix qatori shu qiymatda bo'lsa). */
  async currentFrom(studentId: number, flag: boolean): Promise<string | null> {
    const periods = await this.studentPeriods(studentId);
    const last = periods[periods.length - 1];
    return last && last.value === flag ? last.from : null;
  }

  /** Shu oy uchun o'quvchidan (istalgan guruhda) pul olinganmi — pending chek ham. */
  async hasMoneyForMonth(studentId: number, forMonth: string) {
    return (await this.paidMonths(studentId, forMonth, forMonth)).length > 0;
  }

  /**
   * `fromMonth` dan (`toMonth` gacha) o'quvchi pul to'lagan oylar — reestrga
   * kiritishdan oldin ogohlantirish uchun. Allaqachon reestr bo'lgan qatordagi
   * ortiqcha pul ham hisobga kiradi (u ham o'quvchining puli).
   */
  async paidMonths(
    studentId: number,
    fromMonth: string,
    toMonth?: string,
  ): Promise<RegistryPaidMonth[]> {
    const rows: { forMonth: string; amount: string }[] = await this.ds.query(
      `SELECT TO_CHAR(p."forMonth", 'YYYY-MM-01') AS "forMonth",
              -- amountPaid tasdiq kutayotgan cheklarni ham o'z ichiga oladi
              -- (payments/paid-money.ts); ortiqcha pul — kredit / boshqa
              -- qarzga o'tgani / qo'lda qaytarilgani.
              SUM(p."amountPaid" + p."refundedAmount" + p."creditAmount"
                  + p."transferredOutAmount") AS "amount"
         FROM "payments" p
        WHERE p."studentId" = $1 AND p."forMonth" >= $2::date
          AND ($3::date IS NULL OR p."forMonth" <= $3::date)
        GROUP BY p."forMonth"
       HAVING SUM(p."amountPaid" + p."refundedAmount" + p."creditAmount"
                  + p."transferredOutAmount") > 0
        ORDER BY p."forMonth"`,
      [studentId, fromMonth, toMonth ?? null],
    );
    return rows.map((r) => ({
      forMonth: r.forMonth,
      amount: Math.round(Number(r.amount ?? 0) * 100) / 100,
    }));
  }

  private async upsertStudent(
    studentId: number,
    from: string,
    value: boolean,
    actorId: number | null,
  ) {
    await this.ds.query(
      `INSERT INTO "student_registry_periods" ("studentId", "fromDate", "isRegistry", "changedById")
       VALUES ($1, $2::date, $3, $4)
       ON CONFLICT ("studentId", "fromDate")
       DO UPDATE SET "isRegistry" = EXCLUDED."isRegistry", "changedById" = EXCLUDED."changedById"`,
      [studentId, from, value, actorId],
    );
  }

  /**
   * O'quvchi belgisini `fromDate` kunidan o'zgartiradi (berilmasa — shu oyning
   * 1-kunidan). Belgi qo'yilayotganda o'sha oydan beri pul to'langan oylar
   * bo'lsa: `includePaidMonths` — ular ham reestrga kiradi (pul ortiqcha
   * bo'ladi); aks holda reestr oxirgi to'langan oydan keyingi oydan.
   * Qiymat va sana o'zgarmagan bo'lsa — `changed = false`.
   */
  async setStudentFlag(
    studentId: number,
    next: boolean,
    actorId: number | null,
    opts: { fromDate?: string | null; includePaidMonths?: boolean } = {},
  ): Promise<SetStudentFlagResult> {
    const none: SetStudentFlagResult = {
      changed: false,
      effectiveFrom: null,
      deferred: false,
      recalcFrom: null,
    };
    const [row] = await this.ds.query(
      `SELECT "isRegistry" FROM "students" WHERE "id" = $1`,
      [studentId],
    );
    if (!row) return none;
    const current = !!row.isRegistry;
    const fromDate =
      opts.fromDate && DAY.test(opts.fromDate)
        ? opts.fromDate
        : this.currentMonth();
    const prevFrom = await this.currentFrom(studentId, current);
    if (next === current && (!opts.fromDate || prevFrom === fromDate)) {
      return none;
    }

    let from = fromDate;
    let deferred = false;
    if (next && !opts.includePaidMonths) {
      const paid = await this.paidMonths(studentId, this.monthOf(fromDate));
      if (paid.length) {
        deferred = true;
        from = this.nextMonth(paid[paid.length - 1].forMonth);
      }
    }

    await this.ds.transaction(async (m) => {
      // Tanlangan kundan keyingi tarix bekor bo'ladi — yangi qiymat ustun.
      await m.query(
        `DELETE FROM "student_registry_periods" WHERE "studentId" = $1 AND "fromDate" >= $2::date`,
        [studentId, fromDate],
      );
      if (deferred) {
        // Pul to'langan oylar oddiy holicha qoladi.
        await m.query(
          `INSERT INTO "student_registry_periods" ("studentId", "fromDate", "isRegistry", "changedById")
           VALUES ($1, $2::date, false, $3)`,
          [studentId, fromDate, actorId],
        );
      }
      await m.query(
        `INSERT INTO "student_registry_periods" ("studentId", "fromDate", "isRegistry", "changedById")
         VALUES ($1, $2::date, $3, $4)
         ON CONFLICT ("studentId", "fromDate")
         DO UPDATE SET "isRegistry" = EXCLUDED."isRegistry", "changedById" = EXCLUDED."changedById"`,
        [studentId, from, next, actorId],
      );
      await m.query(`UPDATE "students" SET "isRegistry" = $2 WHERE "id" = $1`, [
        studentId,
        next,
      ]);
    });
    this.studentCache.delete(studentId);

    const months = [this.monthOf(fromDate), this.currentMonth()];
    if (prevFrom) months.push(this.monthOf(prevFrom));
    return {
      changed: true,
      effectiveFrom: from,
      deferred,
      recalcFrom: months.sort()[0],
    };
  }

  /** Belgisi bor (faol yoki yangi) o'quvchilar — o'chirishdan oldin ogohlantirish uchun. */
  async flaggedStudentIds(centerId: number): Promise<number[]> {
    const rows: { id: number }[] = await this.ds.query(
      `SELECT "id" FROM "students"
        WHERE "centerId" = $1 AND "isRegistry" = true AND "status" IN ('ACTIVE', 'new')`,
      [centerId],
    );
    return rows.map((r) => Number(r.id));
  }

  /**
   * Filial sozlamasini SHU OYDAN o'zgartiradi. Yoqilganda shu oy uchun pul
   * olingan belgili o'quvchilar keyingi oydan reestrga o'tadi.
   * @returns belgisi bor o'quvchilar va keyingi oyga qolganlar.
   */
  async setCenterEnabled(
    centerId: number,
    enabled: boolean,
    actorId: number | null,
  ): Promise<{
    studentIds: number[];
    deferredStudentIds: number[];
    inEffectIds: number[];
  }> {
    const current = this.currentMonth();
    const studentIds = await this.flaggedStudentIds(centerId);
    const deferredStudentIds: number[] = [];

    await this.ds.transaction(async (m) => {
      await m.query(
        `DELETE FROM "center_registry_periods" WHERE "centerId" = $1 AND "fromMonth" > $2::date`,
        [centerId, current],
      );
      await m.query(
        `INSERT INTO "center_registry_periods" ("centerId", "fromMonth", "enabled", "changedById")
         VALUES ($1, $2::date, $3, $4)
         ON CONFLICT ("centerId", "fromMonth")
         DO UPDATE SET "enabled" = EXCLUDED."enabled", "changedById" = EXCLUDED."changedById"`,
        [centerId, current, enabled, actorId],
      );
      await m.query(
        `UPDATE "centers" SET "registryEnabled" = $2 WHERE "id" = $1`,
        [centerId, enabled],
      );
    });
    this.centerCache.delete(centerId);

    if (enabled) {
      for (const studentId of studentIds) {
        const periods = await this.studentPeriods(studentId);
        if (!pickRegistryValue(periods, current)) continue;
        if (!(await this.hasMoneyForMonth(studentId, current))) continue;
        await this.upsertStudent(studentId, current, false, actorId);
        await this.upsertStudent(
          studentId,
          this.nextMonth(current),
          true,
          actorId,
        );
        this.studentCache.delete(studentId);
        deferredStudentIds.push(studentId);
      }
    }
    // Shu oy holati haqiqatan o'zgaradigan o'quvchilar (keyingi oyga
    // qoldirilgan yoki belgisi keyingi oydan boshlanadiganlar kirmaydi).
    const inEffectIds: number[] = [];
    for (const studentId of studentIds) {
      if (pickRegistryValue(await this.studentPeriods(studentId), current)) {
        inEffectIds.push(studentId);
      }
    }
    return { studentIds, deferredStudentIds, inEffectIds };
  }
}
