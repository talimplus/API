/**
 * Bir martalik tuzatish (2026-11-29): eski qoida bo'yicha keyingi oyga o'tib
 * ketgan o'qituvchi ulushlarini (`teacher_commission_carryovers`) O'Z OYIGA
 * qaytaradi. Yangi qoida — kech tushgan pul o'sha oy oyligiga qo'shiladi
 * (`calculateTeacherEarningsForMonth`), shuning uchun eski o'tkazmalar ham
 * shunga moslanadi.
 *
 * Har bir o'tkazma uchun:
 *   - qo'shilgan oy (`appliedForMonth`) oyligi MUZLAGAN bo'lsa (pul berib
 *     yopilgan) — o'tkazilmaydi: o'qituvchi bu pulni o'sha oyda olib bo'lgan,
 *     qaytarilsa ikki marta to'lanadi;
 *   - qo'shilgan oyda berilgan pul o'tkazmasiz qoladigan oylikdan ko'p bo'lsa —
 *     ham o'tkazilmaydi (ortiqcha to'lov paydo bo'lardi);
 *   - aks holda: qator o'chiriladi, manba oy va qo'shilgan oy daromadi qayta
 *     hisoblanadi (`force`) — manba oyiga ulush qo'shiladi (berilgan bo'lsa
 *     qayta ochilib "qoldiq" bo'ladi), qo'shilgan oydan ayiriladi.
 * Qo'llanmagan o'tkazma (`appliedForMonth IS NULL`) — o'chiriladi, manba oy
 * qayta hisoblanadi. Idempotent: ikkinchi marta — 0 ta.
 *
 *   node dist/src/scripts/carryovers-to-source-month.js            # dry-run
 *   node dist/src/scripts/carryovers-to-source-month.js --apply    # yozadi
 *   ... --org=38                                                   # bitta tashkilot
 */
process.env.TELEGRAM_DISABLED = 'true';

import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { dayjs } from '@/shared/utils/dayjs';
import { TeacherEarningsService } from '@/modules/teacher-earnings/teacher-earnings.service';
import { isSalaryFrozen, round2 } from '@/modules/staff-salaries/salary-math';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const ORG = Number(args.find((a) => a.startsWith('--org='))?.slice(6) ?? 0);

interface CarryRow {
  id: number;
  teacherId: number;
  organizationId: number;
  fullName: string;
  sourceForMonth: string;
  appliedForMonth: string | null;
  amount: string;
}

const ym = (d: string) => dayjs(d).format('YYYY-MM');

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const ds = app.get(DataSource);
  const earnings = app.get(TeacherEarningsService);

  const rows: CarryRow[] = await ds.query(
    `SELECT c."id", c."teacherId", u."organizationId",
            TRIM(CONCAT(u."firstName", ' ', u."lastName")) AS "fullName",
            TO_CHAR(c."sourceForMonth", 'YYYY-MM-01') AS "sourceForMonth",
            TO_CHAR(c."appliedForMonth", 'YYYY-MM-01') AS "appliedForMonth",
            c."amount"
       FROM "teacher_commission_carryovers" c
       JOIN "users" u ON u."id" = c."teacherId"
      WHERE ($1::int = 0 OR u."organizationId" = $1)
      ORDER BY c."id"`,
    [ORG],
  );
  const salaryOf = async (userId: number, month: string) => {
    const [s] = await ds.query(
      `SELECT * FROM "staff_salaries" WHERE "userId" = $1 AND "forMonth" = $2::date`,
      [userId, month],
    );
    return s ?? null;
  };

  let moved = 0;
  let skipped = 0;
  for (const c of rows) {
    const amount = Number(c.amount);
    const label = `#${c.id} ${c.fullName} (org ${c.organizationId}): ${ym(c.sourceForMonth)} → ${
      c.appliedForMonth ? ym(c.appliedForMonth) : 'qo‘llanmagan'
    } ${amount}`;
    if (c.appliedForMonth) {
      const dst = await salaryOf(c.teacherId, c.appliedForMonth);
      if (isSalaryFrozen(dst)) {
        console.log(`SKIP ${label} — qo'shilgan oy oyligi berib bo'lingan`);
        skipped++;
        continue;
      }
      const paid = Number(dst?.paidAmount ?? 0);
      const baseAfter = round2(Number(dst?.baseSalary ?? 0) - amount);
      if (dst && paid > baseAfter + Number(dst.bonusAmount ?? 0)) {
        console.log(
          `SKIP ${label} — qo'shilgan oyda ${paid} berilgan, o'tkazmasiz ${baseAfter} qoladi`,
        );
        skipped++;
        continue;
      }
    }
    console.log(`${APPLY ? 'MOVE' : 'WOULD MOVE'} ${label}`);
    moved++;
    if (!APPLY) continue;

    await ds.query(
      `DELETE FROM "teacher_commission_carryovers" WHERE "id" = $1`,
      [c.id],
    );
    for (const month of [c.sourceForMonth, c.appliedForMonth]) {
      if (!month) continue;
      const res = await earnings.calculateTeacherEarningsForMonth(
        c.organizationId,
        c.teacherId,
        ym(month),
        { force: true },
      );
      const s = await salaryOf(c.teacherId, month);
      console.log(
        `   ${ym(month)}: daromad ${Number(res.totalEarning)}, oylik ${Number(
          s?.baseSalary ?? 0,
        )}, berilgan ${Number(s?.paidAmount ?? 0)}, holat ${s?.status ?? '—'}`,
      );
    }
  }
  console.log(
    `\nJami: ${moved} ta ${APPLY ? "o'tkazildi" : "o'tkaziladi (dry-run, --apply bilan yozing)"}, ${skipped} ta o'tkazib yuborildi`,
  );
  await app.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
