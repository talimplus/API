/**
 * Ssenariy testi: "TO'LANGAN PUL" qoidasi (`payments/paid-money.ts`, 2026-12-05).
 * Kassir chek yozgan zahoti pul to'langan; tasdiqlash — faqat ichki nazorat.
 *
 * Prod hodisasi (student 657, org 38): L-1 oktyabr 400 000 pending → Sh-1 ga
 * ko'chirildi → ko'chirish pending'ni 0 deb ko'rib ortiqchani o'tkazmadi →
 * tasdiqlanganda ortiqcha avtomatik `refundedAmount` ga yozildi.
 *
 * FAQAT NUSXA BAZADA ishga tushiriladi (ma'lumot yozadi):
 *   createdb -T li_tech li_tech_pending_test
 *   npm run build
 *   DB_NAME=li_tech_pending_test node dist/src/scripts/pending-money.scenario.js
 *   dropdb li_tech_pending_test
 *
 * Lokal nusxadagi org 4 / filial 7 guruhlari (Du/Cho/Ju): A=154 (370 000),
 * B=149 (370 000). "PREV" — o'tgan oy, "CUR" — joriy oy.
 */
process.env.TELEGRAM_DISABLED = 'true';

import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { dayjs } from '@/shared/utils/dayjs';
import { PaymentsService } from '@/modules/payments/payments.service';
import { StudentsService } from '@/modules/students/students.service';
import { UserRole } from '@/common/enums/user-role.enums';
import { confirmedPaidSql } from '@/modules/payments/paid-money';

const ORG = 4;
const CENTER = 7;
const ADMIN = {
  userId: 52,
  role: UserRole.ADMIN,
  organizationId: ORG,
  centerId: CENTER,
} as any;
// Admin yuborgan chek darhol tasdiqlanadi — kassir (pending) uchun qabulxona.
const RECEPTION = { ...ADMIN, role: UserRole.RECEPTION } as any;
const A = 154;
const B = 149;

const PREV = dayjs().subtract(1, 'month').format('YYYY-MM-01');
const CUR = dayjs().format('YYYY-MM-01');
const day = (d: number) => dayjs(PREV).date(d).format('YYYY-MM-DD');
const round2 = (n: number) => Math.round(n * 100) / 100;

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
  due: number;
  paid: number;
  refunded: number;
  moved: number;
  credit: number;
  status: string;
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
  const settle = () => new Promise((r) => setTimeout(r, 300));

  const rows = async (studentId: number): Promise<Row[]> =>
    (
      await ds.query(
        `SELECT p.id, p."groupId", TO_CHAR(p."forMonth", 'YYYY-MM-01') AS "forMonth",
                p."amountDue", p."amountPaid", p."refundedAmount", p."transferredOutAmount",
                p."creditAmount", p.status
           FROM payments p WHERE p."studentId" = $1 ORDER BY p."forMonth", p."groupId"`,
        [studentId],
      )
    ).map((r: any) => ({
      id: Number(r.id),
      groupId: Number(r.groupId),
      forMonth: r.forMonth,
      due: Number(r.amountDue),
      paid: Number(r.amountPaid),
      refunded: Number(r.refundedAmount),
      moved: Number(r.transferredOutAmount),
      credit: Number(r.creditAmount),
      status: r.status,
    }));
  const row = async (sid: number, gid: number, month = PREV) =>
    (await rows(sid)).find((r) => r.groupId === gid && r.forMonth === month)!;
  const debt = async (sid: number) =>
    round2(
      (await rows(sid)).reduce((s, r) => s + Math.max(0, r.due - r.paid), 0),
    );

  /** PREV oyning 1-sanasidan A guruhida o'qiyotgan o'quvchi. */
  const createStudent = async (name: string): Promise<number> => {
    const [{ id }] = await ds.query(
      `INSERT INTO students ("firstName", "lastName", phone, status, "centerId",
                             "activatedAt", "createdAt", "freeMonths")
       VALUES ($1, 'PendingScenario', '+998900000000', 'ACTIVE', $2, $3, $3, 0) RETURNING id`,
      [name, CENTER, `${PREV} 09:00:00`],
    );
    await ds.query(
      `INSERT INTO student_group_enrollments ("studentId", "groupId", "joinedAt")
       VALUES ($1, $2, $3)`,
      [id, A, day(1)],
    );
    await ds.query(
      `INSERT INTO students_groups_groups ("studentsId", "groupsId", "joinedAt") VALUES ($1, $2, $3)`,
      [id, A, day(1)],
    );
    await payments.ensurePaymentsForStudent(id, {
      onlyCurrentMonth: false,
      maxMonthsBack: 3,
    });
    return id;
  };
  const transfer = (sid: number) =>
    students.transferStudents(
      ORG,
      {
        studentIds: [sid],
        fromGroupId: A,
        toGroupId: B,
        transferDate: day(20),
        reason: 'scenario',
      } as any,
      ADMIN,
    );
  /** Ustoz ustamasi bazasi: qatordagi TASDIQLANGAN to'langan pul. */
  const confirmedOf = async (paymentId: number) =>
    Number(
      (
        await ds.query(
          `SELECT ${confirmedPaidSql('p')} AS c FROM payments p WHERE p.id = $1`,
          [paymentId],
        )
      )[0]?.c ?? 0,
    );
  const receipts = async (sid: number) =>
    (await ds.query(
      `SELECT r.id, r."paymentId", r.amount, r.status, r."transferFromPaymentId"
         FROM payment_receipts r JOIN payments p ON p.id = r."paymentId"
        WHERE p."studentId" = $1 ORDER BY r.id`,
      [sid],
    )) as any[];

  const cleanup = async (ids: number[]) => {
    for (const id of ids) {
      await ds.query(
        `DELETE FROM payment_receipts WHERE "paymentId" IN (SELECT id FROM payments WHERE "studentId" = $1)`,
        [id],
      );
      await ds.query(`DELETE FROM payments WHERE "studentId" = $1`, [id]);
      await ds.query(
        `DELETE FROM student_group_enrollments WHERE "studentId" = $1`,
        [id],
      );
      await ds.query(
        `DELETE FROM students_groups_groups WHERE "studentsId" = $1`,
        [id],
      );
      await ds.query(`DELETE FROM attendance WHERE "studentId" = $1`, [id]);
      await ds.query(`DELETE FROM student_events WHERE "studentId" = $1`, [id]);
      await ds.query(`DELETE FROM students WHERE id = $1`, [id]);
    }
  };

  const created: number[] = [];
  try {
    // ── 1. 657 ssenariysi: pending → ko'chirish → tasdiqlash ────────────
    console.log(`\n— 1. Pending pul + ko'chirish (PREV=${PREV}) —`);
    const s1 = await createStudent('Transfer');
    created.push(s1);
    const a0 = await row(s1, A);
    const sub = await payments.submitReceipt(a0.id, a0.due, RECEPTION);
    check('chek pending', (sub as any).receipt.status, 'pending');
    const a1 = await row(s1, A);
    check(
      "chek yozilgan zahoti to'langan (amountPaid, status)",
      [a1.paid, a1.status],
      [a0.due, 'paid'],
    );

    await transfer(s1);
    await settle();
    const a2 = await row(s1, A);
    const b2 = await row(s1, B);
    check('A: qayta hisoblandi (kamaydi)', a2.due < a0.due, true);
    check('A: qolgan pul = yangi qarz', a2.paid, a2.due);
    check(
      "A: ortiqcha B ga o'tdi (transferredOut)",
      a2.moved,
      round2(a0.due - a2.due),
    );
    check("A: refund yo'q", a2.refunded, 0);
    check(
      "B: o'tgan pul bilan to'liq yopildi",
      [b2.paid, b2.status],
      [b2.due, 'paid'],
    );
    const transferReceipt = (await receipts(s1)).find(
      (r) => Number(r.transferFromPaymentId) === a0.id,
    );
    check(
      "B da ko'chirish cheki (transferFromPaymentId)",
      Number(transferReceipt?.amount ?? 0),
      round2(a0.due - a2.due),
    );

    check(
      "ustama bazasi: tasdiqlanmagan pul A da ham, B ga o'tganida ham 0",
      [await confirmedOf(a2.id), await confirmedOf(b2.id)],
      [0, 0],
    );
    const beforeConfirm = await rows(s1);
    await payments.confirmReceipt((sub as any).receipt.id, ADMIN);
    await settle();
    const after = await rows(s1);
    const money = (list: Row[]) =>
      list.map((r) => [r.due, r.paid, r.refunded, r.moved, r.credit, r.status]);
    check(
      "tasdiqlash hech narsani o'zgartirmadi",
      money(after),
      money(beforeConfirm),
    );
    check(
      'tasdiqlashdan keyin ham refund 0',
      after.reduce((s, r) => s + r.refunded, 0),
      0,
    );
    check(
      "tasdiqlangach ustama bazasi = to'langan (A va B)",
      [await confirmedOf(a2.id), await confirmedOf(b2.id)],
      [a2.paid, b2.paid],
    );
    check(
      "A va B PREV: refund yo'q, kredit yo'q",
      [(await row(s1, A)).refunded, (await row(s1, B)).credit],
      [0, 0],
    );

    // ── 2. Pending chek rad etilsa qarz qaytadi ─────────────────────────
    console.log("\n— 2. Rad etish — qarz qaytadan paydo bo'ladi —");
    const s2 = await createStudent('Reject');
    created.push(s2);
    const r0 = await row(s2, A);
    const debt0 = await debt(s2);
    const sub2 = await payments.submitReceipt(r0.id, 100000, RECEPTION);
    check('qarz darhol kamaydi', await debt(s2), round2(debt0 - 100000));
    check('status partial', (await row(s2, A)).status, 'partial');
    await payments.rejectReceipt((sub2 as any).receipt.id, ADMIN, 'test');
    const r1 = await row(s2, A);
    check(
      'rad etildi: amountPaid 0, unpaid',
      [r1.paid, r1.status],
      [0, 'unpaid'],
    );
    check("qarz qaytadan to'liq", await debt(s2), debt0);

    // ── 3. Ko'chirilgan pending pul rad etilsa — o'tkazma ham bekor ─────
    console.log("\n— 3. Ko'chirilgan pending pul rad etildi —");
    const s3 = await createStudent('RejectMoved');
    created.push(s3);
    const m0 = await row(s3, A);
    const sub3 = await payments.submitReceipt(m0.id, m0.due, RECEPTION);
    await transfer(s3);
    await settle();
    const debtBefore = await debt(s3);
    await payments.rejectReceipt((sub3 as any).receipt.id, ADMIN, 'test');
    await settle();
    const ma = await row(s3, A);
    const mb = await row(s3, B);
    check("A: pul 0, ko'chirilgan 0", [ma.paid, ma.moved], [0, 0]);
    check("B: o'tgan pul ham olib tashlandi", mb.paid, 0);
    check(
      "B dagi ko'chirish cheki rad etildi",
      (await receipts(s3))
        .filter((r) => r.transferFromPaymentId)
        .map((r) => r.status),
      ['rejected'],
    );
    check(
      'jami qarz chek summasiga oshdi',
      await debt(s3),
      round2(debtBefore + m0.due),
    );

    // ── 4. Ortiqcha pul, boshqa qarz yo'q → kredit, refund emas ─────────
    console.log("\n— 4. Ortiqcha pul, boshqa qarz yo'q —");
    const s4 = await createStudent('Credit');
    created.push(s4);
    for (const r of await rows(s4)) {
      await payments.submitReceipt(r.id, r.due, ADMIN);
    }
    check("hamma oy to'langan", await debt(s4), 0);
    const p4 = await row(s4, A);
    await payments.applyExclusion(
      p4.id,
      { excludeAmount: 50000, comment: 'scenario' },
      ADMIN,
    );
    await settle();
    const p4b = await row(s4, A);
    check(
      "ortiqcha kreditda, refund yo'q",
      [p4b.credit, p4b.refunded],
      [50000, 0],
    );
    check('kredit balansi', await payments.studentCreditBalance(s4), 50000);
    const ref = await payments.refundStudentCredit(s4, undefined);
    check("kassir 'qaytardim' dedi", ref, { refunded: 50000, creditLeft: 0 });
    const p4c = await row(s4, A);
    check(
      "refundedAmount faqat qo'lda",
      [p4c.credit, p4c.refunded],
      [0, 50000],
    );

    // ── 5. Ortiqcha pul boshqa ochiq qarzga (eskidan yangiga) o'tadi ────
    console.log("\n— 5. Ortiqcha pul boshqa qarzga o'tadi —");
    const s5 = await createStudent('CreditToDebt');
    created.push(s5);
    const prev5 = await row(s5, A);
    const cur5 = await row(s5, A, CUR);
    await payments.submitReceipt(prev5.id, prev5.due, RECEPTION);
    await payments.applyExclusion(
      prev5.id,
      { excludeAmount: 30000, comment: 'scenario' },
      ADMIN,
    );
    await settle();
    const cur5b = await row(s5, A, CUR);
    check(
      "PREV ortiqchasi CUR qarziga o'tdi",
      round2(cur5b.paid - cur5.paid),
      30000,
    );
    const prev5b = await row(s5, A);
    check(
      "PREV: kredit 0, ko'chirilgan 30000, refund 0",
      [prev5b.credit, prev5b.moved, prev5b.refunded],
      [0, 30000, 0],
    );
  } finally {
    await cleanup(created);
    await app.close();
  }
  console.log(`\nNatija: ${passed} ✅, ${failed} ❌`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
