import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { DEFAULT_TIMEZONE } from '@/modules/groups/group-fee.service';
import { dayjs } from '@/shared/utils/dayjs';

export interface RegistryPeriod {
  fromMonth: string; // YYYY-MM-01
  value: boolean;
}

/** `fromMonth <= forMonth` ga mos eng oxirgi qator; bo'lmasa — `false`. */
export function pickRegistryValue(
  periods: RegistryPeriod[],
  forMonth: string,
): boolean {
  let picked = false;
  for (const p of periods) {
    if (p.fromMonth <= forMonth) picked = p.value;
    else break;
  }
  return picked;
}

const CACHE_TTL_MS = 15_000;

/**
 * Davlat reestri — oyga bog'langan ikki tarix:
 * - filial sozlamasi (`center_registry_periods`);
 * - o'quvchi belgisi (`student_registry_periods`).
 * Oy reestr bo'yicha hisoblanadi = ikkalasi ham shu oy uchun `true`.
 *
 * BIZNES QOIDA (2026-11-28, markaz egasi):
 * - belgi qo'yilsa — shu oydan; lekin shu oy uchun o'quvchidan pul olingan
 *   bo'lsa (qisman, to'liq yoki tasdiqlanmagan chek) — pul shu oyda qoladi,
 *   reestr KEYINGI oydan;
 * - belgi olib tashlansa yoki filialda o'chirilsa — shu oydan (o'tgan oylar
 *   tegilmaydi);
 * - filialda o'chirilganda o'quvchi belgilari saqlanadi: qayta yoqilsa ular
 *   yana reestrda (shu oy pul olingani bo'lsa — keyingi oydan).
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

  nextMonth(month = this.currentMonth()): string {
    return dayjs(month).add(1, 'month').format('YYYY-MM-01');
  }

  clearCache() {
    this.studentCache.clear();
    this.centerCache.clear();
  }

  private async loadPeriods(
    table: 'student_registry_periods' | 'center_registry_periods',
    idColumn: 'studentId' | 'centerId',
    valueColumn: 'isRegistry' | 'enabled',
    id: number,
  ): Promise<RegistryPeriod[]> {
    const rows: { fromMonth: string; value: boolean }[] = await this.ds.query(
      `SELECT TO_CHAR("fromMonth", 'YYYY-MM-01') AS "fromMonth",
              "${valueColumn}" AS "value"
         FROM "${table}" WHERE "${idColumn}" = $1
        ORDER BY "fromMonth" ASC`,
      [id],
    );
    return rows.map((r) => ({ fromMonth: r.fromMonth, value: !!r.value }));
  }

  async studentPeriods(studentId: number): Promise<RegistryPeriod[]> {
    const hit = this.studentCache.get(studentId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.v;
    const v = await this.loadPeriods(
      'student_registry_periods',
      'studentId',
      'isRegistry',
      studentId,
    );
    this.studentCache.set(studentId, { at: Date.now(), v });
    return v;
  }

  async centerPeriods(centerId: number): Promise<RegistryPeriod[]> {
    const hit = this.centerCache.get(centerId);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.v;
    const v = await this.loadPeriods(
      'center_registry_periods',
      'centerId',
      'enabled',
      centerId,
    );
    this.centerCache.set(centerId, { at: Date.now(), v });
    return v;
  }

  async isCenterEnabledForMonth(centerId: number, forMonth: string) {
    return pickRegistryValue(await this.centerPeriods(centerId), forMonth);
  }

  /** Shu oy o'quvchidan pul olinmaydimi (filial yoqilgan VA o'quvchi belgilangan). */
  async isRegistryForMonth(
    studentId: number,
    centerId: number | null | undefined,
    forMonth: string,
  ): Promise<boolean> {
    if (!centerId) return false;
    if (!(await this.isCenterEnabledForMonth(centerId, forMonth))) return false;
    return pickRegistryValue(await this.studentPeriods(studentId), forMonth);
  }

  /** Shu oy uchun o'quvchidan (istalgan guruhda) pul olinganmi — pending chek ham. */
  async hasMoneyForMonth(studentId: number, forMonth: string) {
    const rows = await this.ds.query(
      `SELECT 1 FROM "payments" p
        WHERE p."studentId" = $1 AND p."forMonth" = $2::date
          AND (p."amountPaid" > 0 OR EXISTS (
                SELECT 1 FROM "payment_receipts" r
                 WHERE r."paymentId" = p."id" AND r."status" = 'pending'))
        LIMIT 1`,
      [studentId, forMonth],
    );
    return rows.length > 0;
  }

  private async upsertStudent(
    studentId: number,
    fromMonth: string,
    value: boolean,
    actorId: number | null,
  ) {
    await this.ds.query(
      `INSERT INTO "student_registry_periods" ("studentId", "fromMonth", "isRegistry", "changedById")
       VALUES ($1, $2::date, $3, $4)
       ON CONFLICT ("studentId", "fromMonth")
       DO UPDATE SET "isRegistry" = EXCLUDED."isRegistry", "changedById" = EXCLUDED."changedById"`,
      [studentId, fromMonth, value, actorId],
    );
  }

  /**
   * O'quvchi belgisini o'zgartiradi. `effectiveFrom` — kuchga kiradigan oy;
   * `deferred` — shu oy pul olingani uchun keyingi oyga qoldi.
   * Qiymat o'zgarmagan bo'lsa — `changed = false`, hech narsa yozilmaydi.
   */
  async setStudentFlag(
    studentId: number,
    next: boolean,
    actorId: number | null,
  ): Promise<{
    changed: boolean;
    effectiveFrom: string | null;
    deferred: boolean;
  }> {
    const [row] = await this.ds.query(
      `SELECT "isRegistry" FROM "students" WHERE "id" = $1`,
      [studentId],
    );
    if (!row || !!row.isRegistry === next) {
      return { changed: false, effectiveFrom: null, deferred: false };
    }
    const current = this.currentMonth();
    const deferred = next && (await this.hasMoneyForMonth(studentId, current));
    const from = deferred ? this.nextMonth(current) : current;

    await this.ds.transaction(async (m) => {
      // Rejalashtirilgan (kelgusi oy) o'zgarish bekor bo'ladi.
      await m.query(
        `DELETE FROM "student_registry_periods" WHERE "studentId" = $1 AND "fromMonth" > $2::date`,
        [studentId, current],
      );
      if (deferred) {
        // Shu oy oddiy holicha qoladi (avval reestr bo'lmagan — eski qator
        // bo'lsa ham qiymati shu oyga yoziladi).
        await m.query(
          `INSERT INTO "student_registry_periods" ("studentId", "fromMonth", "isRegistry", "changedById")
           VALUES ($1, $2::date, false, $3)
           ON CONFLICT ("studentId", "fromMonth") DO UPDATE SET "isRegistry" = false`,
          [studentId, current, actorId],
        );
      }
      await m.query(
        `INSERT INTO "student_registry_periods" ("studentId", "fromMonth", "isRegistry", "changedById")
         VALUES ($1, $2::date, $3, $4)
         ON CONFLICT ("studentId", "fromMonth")
         DO UPDATE SET "isRegistry" = EXCLUDED."isRegistry", "changedById" = EXCLUDED."changedById"`,
        [studentId, from, next, actorId],
      );
      await m.query(`UPDATE "students" SET "isRegistry" = $2 WHERE "id" = $1`, [
        studentId,
        next,
      ]);
    });
    this.studentCache.delete(studentId);
    return { changed: true, effectiveFrom: from, deferred };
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
