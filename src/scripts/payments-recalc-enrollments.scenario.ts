/**
 * Ssenariy testi (jest DB'siz — CLAUDE.md §9): o'quvchi profili (tekin oy,
 * chegirma) o'zgarganda to'lov qatorlari O'CHIRIB QAYTA YARATILMAYDI va oy
 * ichida yopilgan a'zoliklar (ko'chirilgan guruhlar) qatori yo'qolmaydi.
 *
 * Prod hodisasi (2026-11-30, student 666, org 38): oktyabrda 2 marta
 * ko'chirilgan (L-2 → L-5 → L-3). `freeMonths` oshirilib-qaytarilgach faqat
 * L-3 qatorlari qoldi — L-2 va L-5 oktyabr qatorlari yo'qoldi.
 *
 * FAQAT NUSXA BAZADA ishga tushiriladi (ma'lumot yozadi):
 *   createdb -T li_tech li_tech_recalc_test
 *   npm run build
 *   DB_NAME=li_tech_recalc_test node dist/src/scripts/payments-recalc-enrollments.scenario.js
 *   dropdb li_tech_recalc_test
 *
 * Lokal nusxadagi org 4 / filial 7 guruhlari ishlatiladi (hammasi Du/Cho/Ju):
 * A=154 (370 000), B=149 (370 000), C=155 (350 000). "PREV" — o'tgan oy.
 */
process.env.TELEGRAM_DISABLED = 'true';

import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { dayjs } from '@/shared/utils/dayjs';
import { PaymentsService } from '@/modules/payments/payments.service';
import { StudentsService } from '@/modules/students/students.service';
import { UserRole } from '@/common/enums/user-role.enums';

const ORG = 4;
const CENTER = 7;
const ADMIN = {
  userId: 52,
  role: UserRole.ADMIN,
  organizationId: ORG,
  centerId: CENTER,
} as any;
// Admin yuborgan chek darhol tasdiqlanadi — rad etish uchun qabulxona.
const RECEPTION = { ...ADMIN, role: UserRole.RECEPTION } as any;
const A = 154;
const B = 149;
const C = 155;

const PREV = dayjs().subtract(1, 'month').format('YYYY-MM-01');
const CUR = dayjs().format('YYYY-MM-01');
const day = (d: number) => dayjs(PREV).date(d).format('YYYY-MM-DD');

let failed = 0;
let passed = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) passed++;
  else failed++;
  console.log(
    `${ok ? '✅' : '❌'} ${name}: ${JSON.stringify(actual)}${ok ? '' : ` (kutilgan ${JSON.stringify(expected)})`}`,
  );
}

interface Row {
  id: number;
  groupId: number;
  forMonth: string;
  amountDue: number;
  amountPaid: number;
  status: string;
  lessonsPlanned: number;
  lessonsBillable: number;
  receipts: number;
}

async function main() {
  if (!/test|copy/.test(process.env.DB_NAME ?? '')) {
    throw new Error('Faqat nusxa bazada: DB_NAME=..._test');
  }
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error'],
  });
  const ds = app.get(DataSource);
  const payments = app.get(PaymentsService);
  const students = app.get(StudentsService);

  const rows = async (studentId: number): Promise<Row[]> =>
    (
      await ds.query(
        `SELECT p.id, p."groupId", TO_CHAR(p."forMonth", 'YYYY-MM-01') AS "forMonth",
                p."amountDue", p."amountPaid", p.status, p."lessonsPlanned", p."lessonsBillable",
                (SELECT COUNT(*) FROM payment_receipts r WHERE r."paymentId" = p.id) AS receipts
           FROM payments p WHERE p."studentId" = $1 ORDER BY p."forMonth", p."groupId"`,
        [studentId],
      )
    ).map((r: any) => ({
      id: Number(r.id),
      groupId: Number(r.groupId),
      forMonth: r.forMonth,
      amountDue: Number(r.amountDue),
      amountPaid: Number(r.amountPaid),
      status: r.status,
      lessonsPlanned: Number(r.lessonsPlanned),
      lessonsBillable: Number(r.lessonsBillable),
      receipts: Number(r.receipts),
    }));
  const prevRows = async (sid: number) =>
    (await rows(sid)).filter((r) => r.forMonth === PREV);
  const byGroup = (list: Row[], gid: number) =>
    list.find((r) => r.groupId === gid)!;
  const feeOf: Record<number, number> = {
    [A]: 370000,
    [B]: 370000,
    [C]: 350000,
  };
  const round2 = (n: number) => Math.round(n * 100) / 100;

  /** Oyda 2 marta ko'chirilgan o'quvchi: A [1..15) → B [15..20) → C [20..). */
  const createStudent = async (name: string): Promise<number> => {
    const [{ id }] = await ds.query(
      `INSERT INTO students ("firstName", "lastName", phone, status, "centerId",
                             "activatedAt", "createdAt", "freeMonths")
       VALUES ($1, 'Scenario', '+998900000000', 'ACTIVE', $2, $3, $3, 0) RETURNING id`,
      [name, CENTER, `${PREV} 09:00:00`],
    );
    await ds.query(
      `INSERT INTO student_group_enrollments
         ("studentId", "groupId", "joinedAt", "leftAt", "transferredFromGroupId", "transferredToGroupId")
       VALUES ($1, $2, $5, $6, NULL, $3), ($1, $3, $6, $7, $2, $4), ($1, $4, $7, NULL, $3, NULL)`,
      [id, A, B, C, day(1), day(15), day(20)],
    );
    // Junction — faqat HOZIRGI guruh (ko'chirishdan keyingi haqiqiy holat).
    await ds.query(
      `INSERT INTO students_groups_groups ("studentsId", "groupsId", "joinedAt") VALUES ($1, $2, $3)`,
      [id, C, day(20)],
    );
    await payments.ensurePaymentsForStudent(id, {
      onlyCurrentMonth: false,
      maxMonthsBack: 3,
    });
    return id;
  };

  const cleanup = async (ids: number[]) => {
    for (const id of ids) {
      await ds.query(
        `DELETE FROM payment_receipts WHERE "paymentId" IN (SELECT id FROM payments WHERE "studentId" = $1)`,
        [id],
      );
      await ds.query(`DELETE FROM payments WHERE "studentId" = $1`, [id]);
      await ds.query(`DELETE FROM students WHERE id = $1`, [id]);
    }
  };

  const created: number[] = [];
  try {
    // ── 1. Boshlang'ich holat: 3 ta oktyabr qatori yaratiladi ───────────
    console.log(`\n— 1. Yaratish (PREV=${PREV}) —`);
    const s1 = await createStudent('Free');
    created.push(s1);
    const base = await prevRows(s1);
    check(
      'PREV: 3 guruh uchun qator (A, B, C)',
      base.map((r) => r.groupId).sort(),
      [A, B, C].sort(),
    );
    const planned = base[0].lessonsPlanned;
    check(
      'PREV: darslar A+B+C = oyning barcha darslari',
      base.reduce((s, r) => s + r.lessonsBillable, 0),
      planned,
    );
    for (const r of base) {
      check(
        `PREV g${r.groupId}: summa = narx × ${r.lessonsBillable}/${r.lessonsPlanned}`,
        r.amountDue,
        round2((feeOf[r.groupId] * r.lessonsBillable) / r.lessonsPlanned),
      );
    }

    // Rad etilgan chek A qatorida (pul yo'q — tekin oyni o'zgartirish ruxsat).
    const sub = await payments.submitReceipt(
      byGroup(base, A).id,
      50000,
      RECEPTION,
    );
    await payments.rejectReceipt((sub as any).receipt.id, ADMIN, 'test');

    // ── 2. freeMonths 0 → 2 → 0 ─────────────────────────────────────────
    console.log("\n— 2. freeMonths 0 → 2 (PREV va CUR to'liq tekin) —");
    const before = await rows(s1);
    await students.update(ORG, s1, { freeMonths: 2 } as any, ADMIN.userId);
    const free = await rows(s1);
    check("qatorlar soni o'zgarmadi", free.length, before.length);
    check(
      "id'lar saqlandi",
      free.map((r) => r.id),
      before.map((r) => r.id),
    );
    check(
      'hammasi 0 qarz',
      free.map((r) => r.amountDue),
      before.map(() => 0),
    );
    check(
      'status paid (0/0)',
      [...new Set(free.map((r) => r.status))],
      ['paid'],
    );
    check(
      'A dagi rad etilgan chek saqlandi',
      byGroup(
        free.filter((r) => r.forMonth === PREV),
        A,
      ).receipts,
      1,
    );

    console.log('\n— 2b. freeMonths 2 → 0 (qaytarildi) —');
    await students.update(ORG, s1, { freeMonths: 0 } as any, ADMIN.userId);
    const back = await rows(s1);
    check(
      "id'lar o'sha",
      back.map((r) => r.id),
      before.map((r) => r.id),
    );
    check(
      "summalar boshlang'ichga qaytdi",
      back.map((r) => r.amountDue),
      before.map((r) => r.amountDue),
    );
    check(
      "darslar boshlang'ichga qaytdi",
      back.map((r) => r.lessonsBillable),
      before.map((r) => r.lessonsBillable),
    );
    check('status unpaid', [...new Set(back.map((r) => r.status))], ['unpaid']);
    check(
      'A cheki hamon bor',
      byGroup(
        back.filter((r) => r.forMonth === PREV),
        A,
      ).receipts,
      1,
    );

    // ── 3. Pul tushgan qator: id va cheklar saqlanadi ──────────────────
    console.log('\n— 3. Tasdiqlangan chek bor qator + chegirma —');
    const bRow = byGroup(await prevRows(s1), B);
    const sub2 = await payments.submitReceipt(bRow.id, 10000, ADMIN);
    if ((sub2 as any).pending) {
      await payments.confirmReceipt((sub2 as any).receipt.id, ADMIN);
    }
    let blocked = false;
    try {
      await students.update(ORG, s1, { freeMonths: 1 } as any, ADMIN.userId);
    } catch {
      blocked = true;
    }
    check("pul tushgan oyni tekin qilib bo'lmaydi (422)", blocked, true);

    const beforeDisc = await rows(s1);
    await students.update(
      ORG,
      s1,
      { discountPercent: 10, discountAmount: 0 } as any,
      ADMIN.userId,
    );
    const disc = await rows(s1);
    check(
      "chegirmadan keyin id'lar o'sha",
      disc.map((r) => r.id),
      beforeDisc.map((r) => r.id),
    );
    const discPrev = disc.filter((r) => r.forMonth === PREV);
    check('PREV hali 3 qator', discPrev.length, 3);
    check(
      "PREV summalari tegilmadi (o'tgan oy qayta narxlanmaydi)",
      discPrev.map((r) => r.amountDue),
      beforeDisc.filter((r) => r.forMonth === PREV).map((r) => r.amountDue),
    );
    const bAfter = byGroup(discPrev, B);
    check(
      'B: id, pul, chek saqlandi',
      [bAfter.id, bAfter.amountPaid, bAfter.receipts],
      [bRow.id, 10000, 1],
    );
    check('B: status partial', bAfter.status, 'partial');
    const curC = disc.find((r) => r.forMonth === CUR && r.groupId === C);
    const curCBefore = beforeDisc.find(
      (r) => r.forMonth === CUR && r.groupId === C,
    );
    if (curC && curCBefore) {
      check(
        'CUR C: 10% chegirma',
        curC.amountDue,
        round2(curCBefore.amountDue * 0.9),
      );
    }

    // ── 4. Chegirma davri (student_discount_periods) ───────────────────
    console.log("\n— 4. Chegirma davri qo'shildi —");
    const beforePeriods = await rows(s1);
    await students.update(
      ORG,
      s1,
      {
        discountPeriods: [
          { percent: 20, fromMonth: CUR.slice(0, 7), reason: 'test' },
        ],
      } as any,
      ADMIN.userId,
    );
    const per = await rows(s1);
    check(
      "davrdan keyin id'lar o'sha",
      per.map((r) => r.id),
      beforePeriods.map((r) => r.id),
    );
    check(
      'PREV 3 qator, cheklar saqlandi',
      per.filter((r) => r.forMonth === PREV).map((r) => r.receipts),
      beforePeriods.filter((r) => r.forMonth === PREV).map((r) => r.receipts),
    );

    // ── 5. Qator yo'qolgan holat tiklanadi (eski bug izi) ──────────────
    console.log("\n— 5. Yo'qolgan qatorlar ensure bilan tiklanadi —");
    const s2 = await createStudent('Restore');
    created.push(s2);
    const lost = (await prevRows(s2)).filter((r) => r.groupId !== C);
    await ds.query(`DELETE FROM payments WHERE id = ANY($1::int[])`, [
      lost.map((r) => r.id),
    ]);
    await students.update(ORG, s2, { freeMonths: 1 } as any, ADMIN.userId);
    await students.update(ORG, s2, { freeMonths: 0 } as any, ADMIN.userId);
    const restored = await prevRows(s2);
    check(
      'A va B qayta yaratildi',
      restored.map((r) => r.groupId).sort(),
      [A, B, C].sort(),
    );
    check(
      'summalar avvalgidek',
      restored.filter((r) => r.groupId !== C).map((r) => r.amountDue),
      lost.map((r) => r.amountDue),
    );

    // ── 6. Summadagi chegirma qisman oyda — proporsional ───────────────
    console.log('\n— 6. Qisman oy + summa chegirma (C guruhi, 100 000) —');
    const s3 = await createStudent('AmountDiscount');
    created.push(s3);
    const cBefore = byGroup(await prevRows(s3), C);
    await students.update(
      ORG,
      s3,
      {
        discountPeriods: [
          {
            amount: 100000,
            fromMonth: PREV.slice(0, 7),
            toMonth: CUR.slice(0, 7),
            groupId: C,
            reason: 'test',
          },
        ],
      } as any,
      ADMIN.userId,
    );
    const cAfter = byGroup(await prevRows(s3), C);
    check("C: id o'sha", cAfter.id, cBefore.id);
    check(
      `C: (350 000 − 100 000) × ${cAfter.lessonsBillable}/${cAfter.lessonsPlanned}`,
      cAfter.amountDue,
      round2(
        ((350000 - 100000) * cAfter.lessonsBillable) / cAfter.lessonsPlanned,
      ),
    );
    const otherPrev = (await prevRows(s3)).filter((r) => r.groupId !== C);
    check(
      "A, B tegilmadi (chegirma C ga bog'langan)",
      otherPrev.map((r) => r.amountDue),
      [round2((370000 * 2) / 13), round2((370000 * 6) / 13)],
    );
    const summary: any = await payments.getStudentPaymentSummary(s3, ADMIN);
    const sm = summary.months.find((m: any) => m.paymentId === cAfter.id);
    check(
      'summary: chizilgan narx 250 000, yorliq — ayirilgan qism',
      [sm.fullAmount, sm.discountAmount],
      [
        250000,
        round2((100000 * cAfter.lessonsBillable) / cAfter.lessonsPlanned),
      ],
    );
    check(
      'summary: fullAmount × ulush = amountDue',
      round2((sm.fullAmount * sm.lessonsBillable) / sm.lessonsPlanned),
      sm.amountDue,
    );
  } finally {
    await cleanup(created);
    await app.close();
  }

  console.log(`\n${passed} ✅, ${failed} ❌`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
