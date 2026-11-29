import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Reestr belgisini tasdiqlash (2026-11-29, markaz egasi): `registry.approve`
 * ruxsati bo'lmagan xodim o'quvchini reestrga qo'ysa (yoki olib tashlasa)
 * belgi darhol yozilmaydi — admin tasdiqlashi uchun so'rov bo'lib turadi
 * (to'lov cheklarini tasdiqlash bilan bir xil). Tasdiqlangandagina
 * `student_registry_periods` ga yoziladi.
 *
 * Bir o'quvchiga bittadan ortiq `pending` so'rov bo'lmaydi (partial unique);
 * yangisi yuborilsa eskisi `cancelled` bo'ladi.
 */
export class RegistryRequests1760000000081 implements MigrationInterface {
  name = 'RegistryRequests1760000000081';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "student_registry_requests" (
        "id" SERIAL PRIMARY KEY,
        "studentId" integer NOT NULL REFERENCES "students"("id") ON DELETE CASCADE,
        "centerId" integer REFERENCES "centers"("id") ON DELETE SET NULL,
        "isRegistry" boolean NOT NULL,
        "fromDate" date NOT NULL,
        "includePaidMonths" boolean NOT NULL DEFAULT false,
        "status" varchar(16) NOT NULL DEFAULT 'pending',
        "requestedById" integer REFERENCES "users"("id") ON DELETE SET NULL,
        "reviewedById" integer REFERENCES "users"("id") ON DELETE SET NULL,
        "reviewedAt" timestamp,
        "rejectReason" text,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "UQ_student_registry_requests_pending"
        ON "student_registry_requests" ("studentId") WHERE "status" = 'pending'
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_student_registry_requests_status"
        ON "student_registry_requests" ("status", "createdAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "student_registry_requests"`);
  }
}
