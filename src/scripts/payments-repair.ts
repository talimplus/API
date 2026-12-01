/**
 * Billing repair (audit 2026-11-30). Brings open payment rows of one
 * organization in line with the current rules (docs/billing-spec.md).
 *
 * Dry run (default) — writes nothing, prints three lists:
 *   SAFE     no money on the row (amountPaid = 0, no receipt): applied by --apply
 *   MONEY    the row has confirmed money or a receipt: listed only, never applied
 *            (an admin decides — e.g. refund the surplus)
 *   PAYROLL  the month's teacher salary is already paid: listed only, never applied
 * plus rows that would be created (missing months).
 *
 * Apply — creates the missing rows and recalculates only the SAFE rows. Each
 * row is written in its own transaction under a row lock (the same path the
 * nightly sync uses), so a payment confirmed meanwhile is never overwritten.
 *
 *   npm run build
 *   node dist/src/scripts/payments-repair.js                    # org 38, 3 months, dry run
 *   node dist/src/scripts/payments-repair.js --org=38 --months=3
 *   node dist/src/scripts/payments-repair.js --org=38 --apply
 */
process.env.TELEGRAM_DISABLED = 'true';

import { NestFactory } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { AppModule } from '@/app.module';
import {
  PaymentRowChange,
  PaymentsService,
} from '@/modules/payments/payments.service';

const FIELDS = [
  'amountDue',
  'amountPaid',
  'refunded',
  'planned',
  'billable',
  'excused',
  'status',
  'dueDate',
  'hardDueDate',
];

function diff(before: string, after: string | null): string {
  if (after === null) return 'DELETE';
  const a = before.split('|');
  const b = after.split('|');
  return FIELDS.map((f, i) =>
    a[i] !== b[i] ? `${f}: ${a[i]} → ${b[i]}` : null,
  )
    .filter(Boolean)
    .join(', ');
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name: string) =>
    args.find((a) => a.startsWith(`--${name}=`))?.split('=')[1];
  const orgId = Number(arg('org') ?? 38);
  const months = Number(arg('months') ?? 3);
  const apply = args.includes('--apply');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });
  for (const job of app.get(SchedulerRegistry).getCronJobs().values()) {
    job.stop();
  }
  const payments = app.get(PaymentsService);
  const ds = app.get(DataSource);

  const preview = await payments.syncOpenPayments(orgId, {
    maxMonthsBack: months,
    dryRun: true,
  });
  const ids = preview.changes.map((c) => c.paymentId);
  const money = new Set<number>();
  const payroll = new Set<number>();
  if (ids.length) {
    const rows: { id: number; money: boolean; payroll: boolean }[] =
      await ds.query(
        `SELECT p.id,
                (p."amountPaid" > 0 OR p."refundedAmount" > 0
                  OR p."transferredOutAmount" > 0 OR p."creditAmount" > 0
                  OR EXISTS (SELECT 1 FROM payment_receipts r
                              WHERE r."paymentId" = p.id)) AS money,
                EXISTS (
                  SELECT 1 FROM staff_salaries ss
                   WHERE ss."forMonth" = p."forMonth" AND ss.status = 'paid'
                     AND ss."userId" IN (
                       SELECT g."teacherId" FROM groups g WHERE g.id = p."groupId"
                       UNION
                       SELECT t."teacherId" FROM group_teacher_periods t
                        WHERE t."groupId" = p."groupId")
                ) AS payroll
           FROM payments p
          WHERE p.id = ANY($1::int[])`,
        [ids],
      );
    for (const r of rows) {
      if (r.money) money.add(Number(r.id));
      else if (r.payroll) payroll.add(Number(r.id));
    }
  }
  const safe = preview.changes.filter(
    (c) => !money.has(c.paymentId) && !payroll.has(c.paymentId),
  );
  const print = (title: string, list: PaymentRowChange[]) => {
    console.log(`\n${title}: ${list.length}`);
    for (const c of list) {
      console.log(
        `  payment ${c.paymentId} student=${c.studentId} group=${c.groupId} ${c.forMonth}: ${diff(c.before, c.after)}`,
      );
    }
  };

  console.log(
    `org ${orgId}, last ${months} month(s), ${apply ? 'APPLY' : 'DRY RUN'}`,
  );
  console.log(`\nCREATE (missing rows): ${preview.createdKeys.length}`);
  for (const k of preview.createdKeys) console.log(`  ${k}`);
  print('SAFE (applied with --apply)', safe);
  print(
    'MONEY (not applied — review)',
    preview.changes.filter((c) => money.has(c.paymentId)),
  );
  print(
    'PAYROLL CLOSED (not applied — review)',
    preview.changes.filter((c) => payroll.has(c.paymentId)),
  );

  if (apply) {
    // Only the missing rows: the org-wide recalculation would also touch
    // the MONEY / PAYROLL rows, so it is replaced by the SAFE ids below.
    await payments.ensurePaymentsForOrganization(orgId, {
      maxMonthsBack: months,
    });
    const r = await payments.recalculatePaymentsByIds(
      safe.map((c) => c.paymentId),
      { maxMonthsBack: months },
    );
    console.log(
      `\nApplied: created=${preview.createdKeys.length} updated=${r.updated} deleted=${r.deleted}`,
    );
  } else {
    console.log('\nNothing written. Re-run with --apply to write SAFE rows.');
  }
  await app.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
