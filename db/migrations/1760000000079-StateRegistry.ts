import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Davlat reestri (2026-11-28): reestrdagi o'quvchining oylik to'lovini davlat
 * qoplaydi. Integratsiya yo'q — o'quvchida belgi turadi, davlat tushirgan pul
 * har oy qo'lda kiritiladi.
 *
 * 1) `centers.registryEnabled` + `center_registry_periods` — filial sozlamasi,
 *    oyga bog'langan (o'chirilsa SHU oydan oddiy hisobga qaytadi, o'tgan oylar
 *    tegilmaydi).
 * 2) `students.isRegistry` + `student_registry_periods` — o'quvchi belgisi,
 *    oyga bog'langan. Belgi sozlama o'chirilganda ham saqlanadi.
 * 3) `payments.isRegistry` / `registryAmount` — shu oy reestr bo'yicha
 *    hisoblanganmi va o'qituvchi foizi olinadigan summa (guruh narxi × darslar
 *    ulushi). O'quvchidan `amountDue = 0`.
 * 4) `registry_state_payments` — davlat shu oy uchun filialga tushirgan pul.
 *
 * Backfill kerak emas: hamma joyda default — reestr yo'q.
 */
export class StateRegistry1760000000079 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "centers"
        ADD COLUMN IF NOT EXISTS "registryEnabled" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "center_registry_periods" (
        "id" SERIAL PRIMARY KEY,
        "centerId" integer NOT NULL REFERENCES "centers"("id") ON DELETE CASCADE,
        "fromMonth" date NOT NULL,
        "enabled" boolean NOT NULL,
        "changedById" integer REFERENCES "users"("id") ON DELETE SET NULL,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_center_registry_periods_month"
        ON "center_registry_periods" ("centerId", "fromMonth")
    `);

    await queryRunner.query(`
      ALTER TABLE "students"
        ADD COLUMN IF NOT EXISTS "isRegistry" boolean NOT NULL DEFAULT false
    `);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "student_registry_periods" (
        "id" SERIAL PRIMARY KEY,
        "studentId" integer NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
        "fromMonth" date NOT NULL,
        "isRegistry" boolean NOT NULL,
        "changedById" integer REFERENCES "users"("id") ON DELETE SET NULL,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_student_registry_periods_month"
        ON "student_registry_periods" ("studentId", "fromMonth")
    `);

    await queryRunner.query(`
      ALTER TABLE "payments"
        ADD COLUMN IF NOT EXISTS "isRegistry" boolean NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "registryAmount" numeric(14,2) NOT NULL DEFAULT 0
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_payments_registry_month"
        ON "payments" ("forMonth") WHERE "isRegistry" = true
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "registry_state_payments" (
        "id" SERIAL PRIMARY KEY,
        "centerId" integer NOT NULL REFERENCES "centers"("id") ON DELETE CASCADE,
        "forMonth" date NOT NULL,
        "amount" numeric(14,2) NOT NULL DEFAULT 0,
        "note" text,
        "updatedById" integer REFERENCES "users"("id") ON DELETE SET NULL,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_registry_state_payments_month"
        ON "registry_state_payments" ("centerId", "forMonth")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "registry_state_payments"`);
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_payments_registry_month"`,
    );
    await queryRunner.query(`
      ALTER TABLE "payments"
        DROP COLUMN IF EXISTS "registryAmount",
        DROP COLUMN IF EXISTS "isRegistry"
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS "student_registry_periods"`);
    await queryRunner.query(
      `ALTER TABLE "students" DROP COLUMN IF EXISTS "isRegistry"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "center_registry_periods"`);
    await queryRunner.query(
      `ALTER TABLE "centers" DROP COLUMN IF EXISTS "registryEnabled"`,
    );
  }
}
