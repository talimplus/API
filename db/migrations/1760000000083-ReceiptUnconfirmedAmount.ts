import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * 2026-12-05 (markaz egasi): tasdiqlanmagan pul faqat O'QUVCHI hisobida
 * to'langan; ustoz ustamasiga faqat tasdiqlangan pul kiradi.
 *
 * Tasdiqlanmagan pul ko'chirish / kredit cheki bilan boshqa qatorga o'tishi
 * mumkin. `payment_receipts.unconfirmedAmount` — ko'chirish chekining
 * (`transferFromPaymentId`) manbada hali tasdiqlanmagan puldan kelgan qismi.
 * Manba chek tasdiqlanganda 0 ga tushadi (`PaymentsService.syncUnconfirmed`).
 *
 * Backfill: mavjud ko'chirish cheklari, manbasida pending chek bo'lsa — eskidan
 * yangiga, manbadagi pending summa tugaguncha (bir bosqich; prod'da 0 qator).
 */
export class ReceiptUnconfirmedAmount1760000000083
  implements MigrationInterface
{
  name = 'ReceiptUnconfirmedAmount1760000000083';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment_receipts"
         ADD COLUMN "unconfirmedAmount" numeric(14,2) NOT NULL DEFAULT 0`,
    );
    await queryRunner.query(`
      WITH t AS (
        SELECT r."id", r."amount", r."transferFromPaymentId" AS src,
               SUM(r."amount") OVER (PARTITION BY r."transferFromPaymentId"
                                     ORDER BY r."id") - r."amount" AS "before"
          FROM "payment_receipts" r
         WHERE r."transferFromPaymentId" IS NOT NULL AND r."status" <> 'rejected'
      ),
      p AS (
        SELECT "paymentId", SUM("amount") AS s FROM "payment_receipts"
         WHERE "status" = 'pending' GROUP BY 1
      )
      UPDATE "payment_receipts" r
         SET "unconfirmedAmount" = GREATEST(0, LEAST(t."amount", p.s - t."before"))
        FROM t JOIN p ON p."paymentId" = t.src
       WHERE r."id" = t."id" AND p.s - t."before" > 0`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payment_receipts" DROP COLUMN "unconfirmedAmount"`,
    );
  }
}
