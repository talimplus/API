/**
 * Bir martalik tuzatish: "TO'LANGAN PUL" qoidasi (`payments/paid-money.ts`,
 * 2026-12-05) eski ma'lumotga qo'llanadi.
 *
 * Eski qoidada tasdiq kutayotgan (`pending`) chek puli `amountPaid` ga
 * kirmasdi, tasdiqlanganda esa qarzdan ortgani avtomatik `refundedAmount` ga
 * yozilardi (pul aslida qaytarilmagan — student 657, 597 ...). Skript:
 *
 *  1) har bir qatorda chekda bor, lekin qatorda hisobga olinmagan pulni topadi:
 *       yetishmagan = Σ rad etilmagan cheklar (ko'chirish cheklari ham)
 *                   − (amountPaid + refundedAmount + transferredOutAmount + creditAmount)
 *     va uni `amountPaid` ga qo'shadi (qarzdan ortgani — `creditAmount`);
 *     ikkinchi marta ishga tushirilsa yetishmagan = 0 (idempotent);
 *  2) avtomatik yozilgan `refundedAmount` ni topadi — `refundedAt` shu qatordagi
 *     birorta chekning `confirmedAt` idan ${AUTO_REFUND_SECONDS} soniya ichida —
 *     va uni `creditAmount` ga qaytaradi (qolgan refundlar o'zgarmaydi, ro'yxatda
 *     "tekshiring" deb ko'rsatiladi);
 *  3) kreditni o'quvchining boshqa ochiq qarzlariga eskidan yangiga o'tkazadi
 *     (`applyStudentCredit` bilan bir xil tartib: oy, keyin o'sha guruh, id);
 *  4) ustoz ustamasi farqini ko'rsatadi (dry-run — taxmin: Δ to'langan × ulush ×
 *     foiz; --apply — haqiqiy qayta hisob, oldin/keyin).
 *
 * Ishga tushirish (build'dan keyin):
 *   node dist/src/scripts/pending-money-backfill.js              # DRY-RUN (default)
 *   node dist/src/scripts/pending-money-backfill.js --org=38     # bitta tashkilot
 *   node dist/src/scripts/pending-money-backfill.js --apply      # yozadi
 *
 * Prod'da faqat egasi tasdiqlagandan keyin `--apply`.
 */
process.env.TELEGRAM_DISABLED = 'true';

import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import { PaymentsService } from '@/modules/payments/payments.service';
import { TeacherEarningsService } from '@/modules/teacher-earnings/teacher-earnings.service';
import { UserPayService } from '@/modules/users/user-pay.service';
import { paymentStatusFor } from '@/modules/payments/payment-recalc.util';

const AUTO_REFUND_SECONDS = 10;

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const ORG = Number(args.find((a) => a.startsWith('--org='))?.slice(6) ?? 0);

const num = (v: unknown) => Number(v ?? 0);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

interface Pay {
  id: number;
  orgId: number;
  studentId: number;
  studentName: string;
  groupId: number | null;
  groupName: string | null;
  forMonth: string;
  due: number;
  paid: number;
  refunded: number;
  moved: number;
  credit: number;
  status: string;
  counted: number;
  autoRefund: boolean;
}

interface Snapshot {
  paid: number;
  refunded: number;
  moved: number;
  credit: number;
  status: string;
}

const snap = (p: Pay): Snapshot => ({
  paid: p.paid,
  refunded: p.refunded,
  moved: p.moved,
  credit: p.credit,
  status: p.status,
});

/** Ta'sirlangan o'quvchilarning barcha to'lov qatorlari. */
async function load(ds: DataSource): Promise<Pay[]> {
  const rows = await ds.query(
    `WITH r AS (
       SELECT "paymentId", SUM("amount") AS counted
         FROM payment_receipts WHERE status <> 'rejected' GROUP BY 1
     ),
     auto AS (
       SELECT p.id FROM payments p
        WHERE p."refundedAmount" > 0 AND p."refundedAt" IS NOT NULL
          AND EXISTS (SELECT 1 FROM payment_receipts x
                       WHERE x."paymentId" = p.id AND x."confirmedAt" IS NOT NULL
                         AND ABS(EXTRACT(EPOCH FROM (p."refundedAt" - x."confirmedAt"))) <= $2)
     ),
     touched AS (
       SELECT DISTINCT p."studentId" FROM payments p
         LEFT JOIN r ON r."paymentId" = p.id
        WHERE COALESCE(r.counted, 0)
              - (p."amountPaid" + p."refundedAmount" + p."transferredOutAmount" + p."creditAmount") > 0.009
           OR p.id IN (SELECT id FROM auto)
           OR p."refundedAmount" > 0
           OR p."creditAmount" > 0
     )
     SELECT p.id, c."organizationId" AS "orgId", p."studentId",
            TRIM(CONCAT(s."lastName", ' ', s."firstName")) AS "studentName",
            p."groupId", g.name AS "groupName",
            TO_CHAR(p."forMonth", 'YYYY-MM-01') AS "forMonth",
            p."amountDue", p."amountPaid", p."refundedAmount", p."transferredOutAmount",
            p."creditAmount", p.status, COALESCE(r.counted, 0) AS counted,
            (p.id IN (SELECT id FROM auto)) AS "autoRefund"
       FROM payments p
       JOIN students s ON s.id = p."studentId"
       JOIN centers c ON c.id = s."centerId"
       LEFT JOIN groups g ON g.id = p."groupId"
       LEFT JOIN r ON r."paymentId" = p.id
      WHERE p."studentId" IN (SELECT "studentId" FROM touched)
        AND ($1::int = 0 OR c."organizationId" = $1::int)
      ORDER BY c."organizationId", p."studentId", p."forMonth", p."groupId", p.id`,
    [ORG, AUTO_REFUND_SECONDS],
  );
  return rows.map((r: any) => ({
    id: num(r.id),
    orgId: num(r.orgId),
    studentId: num(r.studentId),
    studentName: r.studentName,
    groupId: r.groupId == null ? null : num(r.groupId),
    groupName: r.groupName ?? null,
    forMonth: r.forMonth,
    due: num(r.amountDue),
    paid: num(r.amountPaid),
    refunded: num(r.refundedAmount),
    moved: num(r.transferredOutAmount),
    credit: num(r.creditAmount),
    status: r.status,
    counted: num(r.counted),
    autoRefund: !!r.autoRefund,
  }));
}

/** Rejani xotirada hisoblaydi (qatorlar joyida o'zgaradi). */
function plan(rows: Pay[]) {
  const before = new Map(rows.map((p) => [p.id, snap(p)]));
  const missingById = new Map<number, number>();
  /** Qatordagi tasdiqlanmagan (pending) pul — ustoz ustamasiga kirmaydi. */
  const unconfirmed = new Map<number, number>();
  const autoById = new Map<number, number>();
  const suspicious: Pay[] = [];

  // 1) chekdagi, lekin qatorda hisobga olinmagan pul
  for (const p of rows) {
    const missing = round2(
      p.counted - (p.paid + p.refunded + p.moved + p.credit),
    );
    if (missing <= 0.009) continue;
    missingById.set(p.id, missing);
    unconfirmed.set(p.id, missing);
    const next = round2(p.paid + missing);
    p.paid = Math.min(next, p.due);
    p.credit = round2(p.credit + (next - p.paid));
    p.status = paymentStatusFor(p.paid, p.due);
  }
  // 2) avtomatik refund → kredit
  for (const p of rows) {
    if (p.refunded <= 0) continue;
    if (!p.autoRefund) {
      suspicious.push(p);
      continue;
    }
    autoById.set(p.id, p.refunded);
    p.credit = round2(p.credit + p.refunded);
    p.refunded = 0;
  }
  // 3) kredit → boshqa ochiq qarzlar (applyStudentCredit tartibi)
  const transfers: { from: number; to: number; amount: number }[] = [];
  const byStudent = new Map<number, Pay[]>();
  for (const p of rows) {
    const list = byStudent.get(p.studentId) ?? [];
    list.push(p);
    byStudent.set(p.studentId, list);
  }
  for (const list of byStudent.values()) {
    const sources = list
      .filter((p) => p.credit > 0)
      .sort((a, b) => a.forMonth.localeCompare(b.forMonth) || a.id - b.id);
    for (const source of sources) {
      const targets = list
        .filter((t) => t.id !== source.id && t.status !== 'paid')
        .sort(
          (a, b) =>
            a.forMonth.localeCompare(b.forMonth) ||
            Number(a.groupId !== source.groupId) -
              Number(b.groupId !== source.groupId) ||
            a.id - b.id,
        );
      for (const t of targets) {
        if (source.credit <= 0) break;
        const gap = round2(t.due - t.paid);
        if (gap <= 0) continue;
        const chunk = round2(Math.min(gap, source.credit));
        source.credit = round2(source.credit - chunk);
        source.moved = round2(source.moved + chunk);
        // Tasdiqlanmagan pul birinchi bo'lib o'tadi (createTransferReceipt).
        const u = Math.min(chunk, unconfirmed.get(source.id) ?? 0);
        unconfirmed.set(
          source.id,
          round2((unconfirmed.get(source.id) ?? 0) - u),
        );
        unconfirmed.set(t.id, round2((unconfirmed.get(t.id) ?? 0) + u));
        t.paid = round2(t.paid + chunk);
        t.status = paymentStatusFor(t.paid, t.due);
        transfers.push({ from: source.id, to: t.id, amount: chunk });
      }
    }
  }
  /** Ustama bazasi: to'langan pulning tasdiqlangan qismi. */
  const confirmedOf = (p: Pay) =>
    round2(p.paid - Math.min(p.paid, unconfirmed.get(p.id) ?? 0));
  return { before, missingById, autoById, suspicious, transfers, confirmedOf };
}

const money = (n: number) =>
  Math.round(n).toLocaleString('ru-RU').replace(/ /g, ' ');

function pad(s: string, n: number) {
  return s.length >= n ? s.slice(0, n) : s + ' '.repeat(n - s.length);
}

async function teacherDeltas(
  app: any,
  ds: DataSource,
  deltas: Map<string, number>,
) {
  const earnings = app.get(TeacherEarningsService);
  const userPay = app.get(UserPayService);
  const out = new Map<string, { name: string; month: string; delta: number }>();
  for (const [key, dPaid] of deltas) {
    if (!dPaid) continue;
    const [gid, month] = key.split('|');
    const teachers: number[] = await earnings.teachersForGroupMonth(
      Number(gid),
      month,
    );
    for (const teacherId of teachers) {
      const [u] = await ds.query(
        `SELECT id, salary, "commissionPercentage",
                TRIM(CONCAT("lastName", ' ', "firstName")) AS name
           FROM users WHERE id = $1`,
        [teacherId],
      );
      if (!u) continue;
      const factor =
        (await earnings.groupShareFactors(teacherId, month)).get(Number(gid)) ??
        0;
      const pay = await userPay.getForMonth(
        {
          id: teacherId,
          salary: u.salary,
          commissionPercentage: u.commissionPercentage,
        },
        month,
      );
      const delta = round2(
        (dPaid * factor * Number(pay.commissionPercentage ?? 0)) / 100,
      );
      const k = `${teacherId}|${month}`;
      const cur = out.get(k) ?? { name: u.name, month, delta: 0 };
      cur.delta = round2(cur.delta + delta);
      out.set(k, cur);
    }
  }
  return out;
}

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  const ds = app.get(DataSource);
  const payments = app.get(PaymentsService);

  const rows = await load(ds);
  const { before, missingById, autoById, suspicious, transfers, confirmedOf } =
    plan(rows);
  const changed = rows.filter((p) => {
    const b = before.get(p.id)!;
    return JSON.stringify(b) !== JSON.stringify(snap(p));
  });

  console.log(
    `\n${APPLY ? 'APPLY' : 'DRY-RUN'} — ${ORG ? `org ${ORG}` : 'barcha tashkilotlar'}`,
  );
  console.log(
    `O'zgaradigan to'lov qatorlari: ${changed.length}; hisobga olinmagan chek puli: ` +
      `${money([...missingById.values()].reduce((s, x) => s + x, 0))} so'm (${missingById.size} qator); ` +
      `avtomatik refund → kredit: ${money([...autoById.values()].reduce((s, x) => s + x, 0))} so'm (${autoById.size} qator); ` +
      `boshqa qarzga o'tkazma: ${transfers.length} ta.\n`,
  );
  const head =
    pad('org', 4) +
    pad("o'quvchi", 30) +
    pad("to'lov", 7) +
    pad('guruh', 22) +
    pad('oy', 8) +
    pad('qarz', 10) +
    pad("to'langan eski→yangi", 24) +
    pad('status eski→yangi', 20) +
    pad('refund eski→yangi', 20) +
    pad("kredit/o'tkazilgan", 20) +
    'sabab';
  console.log(head);
  console.log('-'.repeat(head.length + 10));
  for (const p of changed) {
    const b = before.get(p.id)!;
    const why = [
      missingById.has(p.id) &&
        `chek ${money(missingById.get(p.id)!)} hisobga olindi`,
      autoById.has(p.id) && `avto-refund ${money(autoById.get(p.id)!)} bekor`,
      transfers.some((t) => t.to === p.id) &&
        `${money(transfers.filter((t) => t.to === p.id).reduce((s, t) => s + t.amount, 0))} boshqa oydan o'tdi`,
      transfers.some((t) => t.from === p.id) &&
        `${money(transfers.filter((t) => t.from === p.id).reduce((s, t) => s + t.amount, 0))} boshqa qarzga o'tdi`,
    ]
      .filter(Boolean)
      .join('; ');
    console.log(
      pad(String(p.orgId), 4) +
        pad(`${p.studentId} ${p.studentName}`, 30) +
        pad(String(p.id), 7) +
        pad(p.groupName ?? '—', 22) +
        pad(p.forMonth.slice(0, 7), 8) +
        pad(money(p.due), 10) +
        pad(`${money(b.paid)} → ${money(p.paid)}`, 24) +
        pad(`${b.status} → ${p.status}`, 20) +
        pad(`${money(b.refunded)} → ${money(p.refunded)}`, 20) +
        pad(`${money(p.credit)} / ${money(p.moved - b.moved)}`, 20) +
        why,
    );
  }

  if (suspicious.length) {
    console.log(
      `\nTekshiring — tasdiqlash bilan bir vaqtda yozilmagan refundlar (o'zgartirilmaydi):`,
    );
    for (const p of suspicious) {
      console.log(
        `  org ${p.orgId}, ${p.studentId} ${p.studentName}, to'lov ${p.id} (${p.forMonth.slice(0, 7)}): ${money(p.refunded)}`,
      );
    }
  }

  // Ustama farqi
  const deltas = new Map<string, number>();
  for (const p of changed) {
    if (!p.groupId) continue;
    const key = `${p.groupId}|${p.forMonth}`;
    deltas.set(
      key,
      // Eski qatorlarda tasdiqlanmagan pul `amountPaid` ga kirmagan edi.
      round2((deltas.get(key) ?? 0) + confirmedOf(p) - before.get(p.id)!.paid),
    );
  }
  const est = await teacherDeltas(app, ds, deltas);
  console.log(
    `\nUstoz ustamasi farqi (${APPLY ? 'taxmin, keyin haqiqiysi' : 'taxmin'}):`,
  );
  for (const [, v] of est) {
    if (!v.delta) continue;
    console.log(
      `  ${pad(v.name, 30)} ${v.month.slice(0, 7)}  ${v.delta > 0 ? '+' : ''}${money(v.delta)}`,
    );
  }

  if (!APPLY) {
    console.log('\nDRY-RUN: hech narsa yozilmadi. Yozish uchun: --apply');
    await app.close();
    return;
  }

  const teacherIds = new Set(
    [...est.keys()].map((k) => Number(k.split('|')[0])),
  );
  const earningsBefore = await ds.query(
    `SELECT "teacherId", TO_CHAR("forMonth", 'YYYY-MM') AS m, "totalEarning"
       FROM teacher_monthly_earnings WHERE "teacherId" = ANY($1::int[])`,
    [[...teacherIds]],
  );

  // 1–2: qator darajasida (qulf bilan, qayta o'qib) — keyin 3: servis.
  const students = new Set<number>();
  for (const p of rows) {
    const missing = missingById.get(p.id) ?? 0;
    const auto = autoById.has(p.id);
    if (!missing && !auto) continue;
    students.add(p.studentId);
    await ds.transaction(async (m) => {
      const [x] = await m.query(
        `SELECT "amountDue", "amountPaid", "refundedAmount", "refundedAt",
                "transferredOutAmount", "creditAmount",
                (SELECT COALESCE(SUM(amount), 0) FROM payment_receipts
                  WHERE "paymentId" = $1 AND status <> 'rejected') AS counted
           FROM payments WHERE id = $1 FOR UPDATE`,
        [p.id],
      );
      const due = num(x.amountDue);
      let paid = num(x.amountPaid);
      let refunded = num(x.refundedAmount);
      let credit = num(x.creditAmount);
      const gap = round2(
        num(x.counted) -
          (paid + refunded + num(x.transferredOutAmount) + credit),
      );
      if (gap > 0.009) {
        const next = round2(paid + gap);
        paid = Math.min(next, due);
        credit = round2(credit + next - paid);
      }
      if (auto && refunded > 0) {
        credit = round2(credit + refunded);
        refunded = 0;
      }
      await m.query(
        `UPDATE payments SET "amountPaid" = $2::numeric, "refundedAmount" = $3::numeric,
                "refundedAt" = CASE WHEN $3::numeric > 0 THEN "refundedAt" ELSE NULL END,
                "creditAmount" = $4::numeric, status = $5 WHERE id = $1`,
        [p.id, paid, refunded, credit, paymentStatusFor(paid, due)],
      );
    });
  }
  for (const studentId of students) {
    await payments.applyStudentCredit(studentId);
  }
  // Ustama: rejada to'langan puli o'zgargan (guruh, oy) juftliklari —
  // ketma-ket. Qayta `load()` qilinmaydi: tuzatilgan o'quvchilar endi uning
  // filtriga tushmaydi (2026-12-05 prod: ustama faqat 3 ustozda yangilangan edi).
  const keys = [...deltas].filter(([, d]) => d).map(([key]) => key);
  for (const key of keys) {
    const [gid, month] = key.split('|');
    await payments.recalcTeacherEarningsForGroupMonth(Number(gid), month);
  }
  // Kreditni o'tkazishdagi fon (fire-and-forget) hisoblar tugashini kutamiz.
  await new Promise((r) => setTimeout(r, 3000));
  const earningsAfter = await ds.query(
    `SELECT "teacherId", TO_CHAR("forMonth", 'YYYY-MM') AS m, "totalEarning"
       FROM teacher_monthly_earnings WHERE "teacherId" = ANY($1::int[])`,
    [[...teacherIds]],
  );
  console.log(
    "\nUstama — haqiqiy farq (muzlagan, ya'ni berib bo'lingan oylik kamaymaydi):",
  );
  for (const a of earningsAfter) {
    const b = earningsBefore.find(
      (x: any) => x.teacherId === a.teacherId && x.m === a.m,
    );
    const d = round2(num(a.totalEarning) - num(b?.totalEarning));
    if (d)
      console.log(
        `  teacher ${a.teacherId} ${a.m}: ${d > 0 ? '+' : ''}${money(d)}`,
      );
  }
  console.log(`\nAPPLY tugadi: ${students.size} o'quvchi.`);
  await app.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
