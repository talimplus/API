import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { RegistryPeriodsService } from '@/modules/registry/registry-periods.service';
import {
  StudentRegistryResult,
  StudentRegistryService,
} from '@/modules/students/student-registry.service';
import { CurrentUser } from '@/common/types/current.user';
import { RolesService } from '@/modules/roles/roles.service';
import { returningRows } from '@/shared/utils/returning-rows';

/** Reestr so'rovlarini tasdiqlash ruxsati (presetlarda yo'q — default admin). */
export const REGISTRY_APPROVE_PERMISSION = 'registry.approve';

export enum RegistryRequestStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  /** Yangi so'rov yoki tasdiqlovchining o'zi belgini o'zgartirgani bilan bekor bo'ldi. */
  CANCELLED = 'cancelled',
}

export interface RegistryRequestBrief {
  id: number;
  status: RegistryRequestStatus;
  isRegistry: boolean;
  fromDate: string;
  includePaidMonths: boolean;
  requestedBy: string | null;
  createdAt: string;
}

const BRIEF_SQL = `
  SELECT r."id", r."status", r."isRegistry", r."includePaidMonths", r."createdAt",
         TO_CHAR(r."fromDate", 'YYYY-MM-DD') AS "fromDate",
         NULLIF(TRIM(CONCAT(u."firstName", ' ', u."lastName")), '') AS "requestedBy"
    FROM "student_registry_requests" r
    LEFT JOIN "users" u ON u."id" = r."requestedById"`;

/**
 * Reestr belgisini tasdiqlash oqimi: `registry.approve` siz xodim qo'ygan
 * belgi so'rov bo'lib turadi, tasdiqlangandagina `StudentRegistryService.apply`
 * bilan yoziladi (qayta hisob ham shunda). Bir o'quvchiga bitta `pending`.
 */
@Injectable()
export class StudentRegistryRequestsService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly roles: RolesService,
    private readonly registry: StudentRegistryService,
    private readonly registryPeriods: RegistryPeriodsService,
  ) {}

  canApprove(user: CurrentUser): Promise<boolean> {
    return this.roles.userHasPermission(user, [REGISTRY_APPROVE_PERMISSION]);
  }

  /**
   * Formadan kelgan belgi: tasdiqlovchi bo'lsa — darhol yoziladi (va eski
   * kutilayotgan so'rov bekor bo'ladi), aks holda — so'rov.
   */
  async applyOrRequest(
    user: CurrentUser,
    studentId: number,
    centerId: number | null,
    next: boolean,
    opts: { fromDate?: string | null; includePaidMonths: boolean },
  ): Promise<{
    registry: StudentRegistryResult | null;
    registryRequest: RegistryRequestBrief | null;
  }> {
    if (await this.canApprove(user)) {
      await this.cancelPending(studentId);
      const registry = await this.registry.apply(
        studentId,
        next,
        user.userId ?? null,
        opts,
      );
      return { registry, registryRequest: null };
    }
    const registryRequest = await this.submit(
      studentId,
      centerId,
      next,
      opts.fromDate,
      opts.includePaidMonths,
      user.userId ?? null,
    );
    return { registry: null, registryRequest };
  }

  /** O'quvchining kutilayotgan so'rovi (forma uchun) yoki `null`. */
  async pendingFor(studentId: number): Promise<RegistryRequestBrief | null> {
    const [row] = await this.ds.query(
      `${BRIEF_SQL} WHERE r."studentId" = $1 AND r."status" = 'pending'`,
      [studentId],
    );
    return row ? this.brief(row) : null;
  }

  /** Yangi so'rov; shu o'quvchining eski `pending` so'rovi bekor bo'ladi. */
  async submit(
    studentId: number,
    centerId: number | null,
    isRegistry: boolean,
    fromDate: string | null | undefined,
    includePaidMonths: boolean,
    actorId: number | null,
  ): Promise<RegistryRequestBrief> {
    await this.cancelPending(studentId);
    const from =
      fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate)
        ? fromDate
        : this.registryPeriods.currentMonth();
    const [row] = await this.ds.query(
      `INSERT INTO "student_registry_requests"
         ("studentId", "centerId", "isRegistry", "fromDate", "includePaidMonths", "requestedById")
       VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING "id"`,
      [studentId, centerId, isRegistry, from, includePaidMonths, actorId],
    );
    return (await this.pendingFor(studentId)) ?? this.brief({ id: row.id });
  }

  /** Tasdiqlovchi belgini o'zi o'zgartirsa — kutilayotgan so'rov eskirdi. */
  async cancelPending(studentId: number): Promise<void> {
    await this.ds.query(
      `UPDATE "student_registry_requests" SET "status" = 'cancelled', "reviewedAt" = now()
        WHERE "studentId" = $1 AND "status" = 'pending'`,
      [studentId],
    );
  }

  async list(
    organizationId: number,
    q: { status?: string; centerId?: number; page?: number; limit?: number },
  ) {
    const status = Object.values(RegistryRequestStatus).includes(
      q.status as RegistryRequestStatus,
    )
      ? q.status
      : RegistryRequestStatus.PENDING;
    const limit = Math.min(Math.max(Number(q.limit) || 20, 1), 100);
    const page = Math.max(Number(q.page) || 1, 1);
    const params = [organizationId, status, q.centerId ?? null];
    const where = `c."organizationId" = $1 AND r."status" = $2
                   AND ($3::int IS NULL OR r."centerId" = $3)`;
    const rows = await this.ds.query(
      `SELECT r."id", r."studentId", r."status", r."isRegistry", r."includePaidMonths",
              TO_CHAR(r."fromDate", 'YYYY-MM-DD') AS "fromDate",
              r."createdAt", r."reviewedAt", r."rejectReason", r."centerId",
              c."name" AS "centerName",
              NULLIF(TRIM(CONCAT(s."lastName", ' ', s."firstName")), '') AS "studentName",
              s."phone" AS "studentPhone", s."isRegistry" AS "currentIsRegistry",
              NULLIF(TRIM(CONCAT(u."firstName", ' ', u."lastName")), '') AS "requestedBy",
              NULLIF(TRIM(CONCAT(v."firstName", ' ', v."lastName")), '') AS "reviewedBy",
              (SELECT STRING_AGG(g."name", ', ' ORDER BY g."name")
                 FROM "students_groups_groups" sg JOIN "groups" g ON g."id" = sg."groupsId"
                WHERE sg."studentsId" = s."id") AS "groups"
         FROM "student_registry_requests" r
         JOIN "students" s ON s."id" = r."studentId"
         JOIN "centers" c ON c."id" = s."centerId"
         LEFT JOIN "users" u ON u."id" = r."requestedById"
         LEFT JOIN "users" v ON v."id" = r."reviewedById"
        WHERE ${where}
        ORDER BY r."createdAt" ${status === RegistryRequestStatus.PENDING ? 'ASC' : 'DESC'}
        LIMIT ${limit} OFFSET ${(page - 1) * limit}`,
      params,
    );
    const [{ total }] = await this.ds.query(
      `SELECT COUNT(*)::int AS "total" FROM "student_registry_requests" r
         JOIN "students" s ON s."id" = r."studentId"
         JOIN "centers" c ON c."id" = s."centerId" WHERE ${where}`,
      params,
    );
    const items = await Promise.all(
      rows.map(async (r: any) => ({
        ...r,
        studentId: Number(r.studentId),
        centerId: r.centerId ? Number(r.centerId) : null,
        // Kutilayotgan "qo'yish" so'rovida — o'sha kundan beri to'langan oylar
        // (tasdiqlovchi ham "shu oyni ham kiritilsinmi?" deb so'raladi).
        paidMonths:
          r.status === RegistryRequestStatus.PENDING && r.isRegistry
            ? await this.registryPeriods.paidMonths(
                Number(r.studentId),
                this.registryPeriods.monthOf(r.fromDate),
              )
            : [],
      })),
    );
    return { items, total, page, limit };
  }

  async pendingCount(organizationId: number, centerId?: number) {
    const [{ count }] = await this.ds.query(
      `SELECT COUNT(*)::int AS "count" FROM "student_registry_requests" r
         JOIN "students" s ON s."id" = r."studentId"
         JOIN "centers" c ON c."id" = s."centerId"
        WHERE c."organizationId" = $1 AND r."status" = 'pending'
          AND ($2::int IS NULL OR r."centerId" = $2)`,
      [organizationId, centerId ?? null],
    );
    return { pending: count };
  }

  /**
   * Tasdiqlash: so'rov avval "olinadi" (ikki admin bir vaqtda ikki marta
   * qo'llamasin), keyin belgi yoziladi; xato bo'lsa so'rov `pending` ga qaytadi.
   * `includePaidMonths` berilmasa — so'rovchining javobi.
   */
  async approve(
    organizationId: number,
    id: number,
    actor: CurrentUser,
    includePaidMonths?: boolean,
  ): Promise<{ id: number; registry: StudentRegistryResult | null }> {
    const req = await this.findOwn(organizationId, id);
    const [claimed] = returningRows<{ includePaidMonths: boolean }>(
      await this.ds.query(
        `UPDATE "student_registry_requests"
          SET "status" = 'approved', "reviewedById" = $2, "reviewedAt" = now(),
              "includePaidMonths" = COALESCE($3, "includePaidMonths")
        WHERE "id" = $1 AND "status" = 'pending'
        RETURNING "includePaidMonths"`,
        [id, actor.userId ?? null, includePaidMonths ?? null],
      ),
    );
    if (!claimed) {
      throw new BadRequestException('So‘rov allaqachon ko‘rib chiqilgan');
    }
    try {
      const current = await this.registry.currentFlag(req.studentId);
      // Filial sozlamasi tasdiqlash paytida ham tekshiriladi (o'chirilgan bo'lishi mumkin).
      await this.registry.assertCanSet(
        actor,
        current.centerId,
        req.isRegistry,
        current.isRegistry,
        true,
      );
      const registry = await this.registry.apply(
        req.studentId,
        req.isRegistry,
        actor.userId ?? null,
        {
          fromDate: req.fromDate,
          includePaidMonths: !!claimed.includePaidMonths,
        },
      );
      return { id, registry };
    } catch (e) {
      await this.ds.query(
        `UPDATE "student_registry_requests"
            SET "status" = 'pending', "reviewedById" = NULL, "reviewedAt" = NULL
          WHERE "id" = $1`,
        [id],
      );
      throw e;
    }
  }

  async reject(
    organizationId: number,
    id: number,
    actorId: number | null,
    reason?: string | null,
  ) {
    await this.findOwn(organizationId, id);
    const [row] = returningRows<{ id: number }>(
      await this.ds.query(
        `UPDATE "student_registry_requests"
          SET "status" = 'rejected', "reviewedById" = $2, "reviewedAt" = now(),
              "rejectReason" = $3
        WHERE "id" = $1 AND "status" = 'pending' RETURNING "id"`,
        [id, actorId, reason?.trim() || null],
      ),
    );
    if (!row)
      throw new BadRequestException('So‘rov allaqachon ko‘rib chiqilgan');
    return { id, status: RegistryRequestStatus.REJECTED };
  }

  private async findOwn(organizationId: number, id: number) {
    const [row] = await this.ds.query(
      `SELECT r."studentId", r."isRegistry", TO_CHAR(r."fromDate", 'YYYY-MM-DD') AS "fromDate"
         FROM "student_registry_requests" r
         JOIN "students" s ON s."id" = r."studentId"
         JOIN "centers" c ON c."id" = s."centerId"
        WHERE r."id" = $1 AND c."organizationId" = $2`,
      [id, organizationId],
    );
    if (!row) throw new NotFoundException('So‘rov topilmadi');
    return {
      studentId: Number(row.studentId),
      isRegistry: !!row.isRegistry,
      fromDate: row.fromDate as string,
    };
  }

  private brief(row: any): RegistryRequestBrief {
    return {
      id: Number(row.id),
      status: row.status ?? RegistryRequestStatus.PENDING,
      isRegistry: !!row.isRegistry,
      fromDate: row.fromDate ?? '',
      includePaidMonths: !!row.includePaidMonths,
      requestedBy: row.requestedBy ?? null,
      createdAt: row.createdAt,
    };
  }
}
