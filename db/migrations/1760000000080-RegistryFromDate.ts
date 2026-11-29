import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Davlat reestri belgisi KUN aniqligida (2026-11-29, markaz egasi):
 * - `student_registry_periods.fromMonth` → `fromDate` — belgi istalgan kundan
 *   (masalan 15-oktabr) boshlanadi; oy darslar soni bo'yicha o'quvchi va
 *   davlat orasida bo'linadi. Eski qatorlar oyning 1-kuni — ma'nosi o'zgarmaydi.
 * - `payments.registryLessons` — shu oyning reestrga tushgan darslari
 *   (`registryAmount = guruh narxi × registryLessons / lessonsPlanned`).
 */
export class RegistryFromDate1760000000080 implements MigrationInterface {
  name = 'RegistryFromDate1760000000080';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'student_registry_periods' AND column_name = 'fromMonth') THEN
          ALTER TABLE "student_registry_periods" RENAME COLUMN "fromMonth" TO "fromDate";
        END IF;
      END $$;
    `);
    await queryRunner.query(`
      ALTER TABLE "payments"
        ADD COLUMN IF NOT EXISTS "registryLessons" integer NOT NULL DEFAULT 0
    `);
    // Backfill: avvalgi reestr qatorlari butun oy reestrda edi.
    await queryRunner.query(`
      UPDATE "payments" SET "registryLessons" = COALESCE("lessonsBillable", 0)
       WHERE "isRegistry" = true AND "registryLessons" = 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "payments" DROP COLUMN IF EXISTS "registryLessons"`,
    );
    await queryRunner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_name = 'student_registry_periods' AND column_name = 'fromDate') THEN
          ALTER TABLE "student_registry_periods" RENAME COLUMN "fromDate" TO "fromMonth";
        END IF;
      END $$;
    `);
  }
}
