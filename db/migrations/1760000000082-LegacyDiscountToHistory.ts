import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Billing audit 2026-11-30 (D12): for students with no "all groups" row in
 * `student_base_discounts`, billing still reads the old
 * `students.discountPercent / discountAmount` columns. Elsewhere those columns
 * are only a copy of the last value entered, so the same column means two
 * different things.
 *
 * This writes the column value as the student's first "all groups" history
 * row. Amounts do not change: with a single row, every month resolves to that
 * row (latest `fromMonth <= month`, earlier months fall back to the earliest
 * row) — exactly the value the column fallback gave.
 *
 * `fromMonth` = month the student started (Tashkent), or creation month.
 * Only non-zero values are copied; students with a NULL-scope row are skipped.
 */
export class LegacyDiscountToHistory1760000000082
  implements MigrationInterface
{
  name = 'LegacyDiscountToHistory1760000000082';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO "student_base_discounts"
             ("studentId", "groupId", "fromMonth", "percent", "amount", "reason")
      SELECT s."id",
             NULL,
             DATE_TRUNC('month',
               (COALESCE(s."activatedAt", s."createdAt") AT TIME ZONE 'UTC')
                 AT TIME ZONE 'Asia/Tashkent')::date,
             COALESCE(s."discountPercent", 0),
             COALESCE(s."discountAmount", 0),
             s."discountReason"
        FROM "students" s
       WHERE (COALESCE(s."discountPercent", 0) > 0
              OR COALESCE(s."discountAmount", 0) > 0)
         AND NOT EXISTS (
               SELECT 1 FROM "student_base_discounts" b
                WHERE b."studentId" = s."id" AND b."groupId" IS NULL)
      ON CONFLICT ("studentId", COALESCE("groupId", 0), "fromMonth") DO NOTHING
    `);
  }

  public async down(): Promise<void> {
    // Data backfill: the rows are indistinguishable from ones written by the
    // app afterwards, and billing gives the same amounts either way.
  }
}
