import {
  BadRequestException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Student } from '@/modules/students/entities/students.entity';
import { Group } from '@/modules/groups/entities/groups.entity';
import { PaymentsService } from '@/modules/payments/payments.service';
import { StudentGroupFeeService } from '@/modules/students/student-group-fee.service';
import { ValidationException } from '@/common/exceptions/validation.exception';
import { dayjs } from '@/shared/utils/dayjs';
import { OverpaymentMode } from '@/common/enums/overpayment-mode.enum';

const TZ = 'Asia/Tashkent';
/** Qayta hisoblash chegarasi — orqaga sanalash bilan bir xil (24 oy). */
const MAX_MONTHS_BACK = 23;

/**
 * Adashib yozilgan shaxsiy narxni bitta GURUHDA olib tashlash (2026-11-20).
 *
 * Reception ba'zan guruh narxini o'quvchining shaxsiy narxi qilib yozib
 * qo'ygan: keyin guruh narxi o'zgarsa bu o'quvchiga o'tmaydi. Admin guruh va
 * aniq SANANI tanlaydi (default — o'quvchi faollashgan kun), o'sha kundan shu
 * guruhda guruh narxi ishlatiladi va to'lovlar (to'langan oylar ham) qayta
 * hisoblanadi:
 * - yangi narx qimmat — farq qarz bo'lib qoladi;
 * - arzon — ortiqcha pul avval o'quvchining boshqa ochiq qarzlariga o'tadi;
 *   qolgani admin tanlovi bilan qaytarilgan deb belgilanadi (`refund`) yoki
 *   kredit bo'lib keyingi oylarni kutadi (`carry`).
 * Tanlangan sanadan oldingi darslar (shu oyda ham) eski narxda qoladi; boshqa guruhlar tegilmaydi.
 */
@Injectable()
export class StudentPersonalFeeService {
  constructor(
    @InjectRepository(Student)
    private readonly studentRepo: Repository<Student>,
    @InjectRepository(Group)
    private readonly groupRepo: Repository<Group>,
    private readonly groupFees: StudentGroupFeeService,
    @Inject(forwardRef(() => PaymentsService))
    private readonly paymentsService: PaymentsService,
  ) {}

  /** Ta'sir (hech narsa yozmaydi). `fromDate` berilmasa — default kun. */
  async preview(
    organizationId: number,
    studentId: number,
    groupId: number,
    fromDate?: string,
  ) {
    const student = await this.load(organizationId, studentId);
    const group = await this.loadGroup(student, groupId);
    const defaultFromDate = this.defaultFromDate(student);
    const date = this.normalizeDate(fromDate ?? defaultFromDate);
    await this.assertHasPersonalFee(student, group, date);

    const result = await this.paymentsService.previewBackdating([
      {
        student,
        group,
        fromMonth: dayjs(date).startOf('month').format('YYYY-MM-01'),
        personalFeeClearedFrom: date,
      },
    ]);
    return {
      groupId: group.id,
      groupName: group.name,
      fromDate: date,
      defaultFromDate,
      minDate: this.minDate(),
      personalFee: await this.groupFees.feeAt(student.id, group.id, date),
      ...result,
    };
  }

  /**
   * Narxni olib tashlaydi, `fromDate` dan bugungacha qayta hisoblaydi va
   * ortiqcha pulni tanlov bo'yicha qaytaradi yoki keyingi oylarga o'tkazadi.
   */
  async apply(
    organizationId: number,
    studentId: number,
    groupId: number,
    fromDate: string,
    overpayment: OverpaymentMode,
    performedById?: number | null,
  ) {
    const student = await this.load(organizationId, studentId);
    const group = await this.loadGroup(student, groupId);
    const date = this.normalizeDate(fromDate);
    await this.assertHasPersonalFee(student, group, date);

    const before = await this.releasedByPayment(student.id, group.id, date);

    await this.groupFees.clearFrom(student.id, group.id, date);
    await this.studentRepo.update(student.id, {
      monthlyFee: await this.groupFees.legacyFee(
        student.id,
        (student.groups ?? []).map((g) => g.id),
      ),
    });
    // Ortiqcha pul qayta hisobning o'zida kredit bo'ladi va o'quvchining
    // boshqa ochiq qarzlariga o'tadi (`paid-money.ts`).
    await this.paymentsService.rebillAfterBackdating({
      studentIds: [student.id],
      groupIds: [group.id],
      fromDate: date,
    });
    // Qolgan kredit bo'lsa — shu amal muallifi nomidan qarzlarga.
    await this.paymentsService.applyStudentCredit(student.id, performedById);

    // Qayta hisoblashda bo'shagan ortiqcha pul (faqat shu amal sabab).
    const after = await this.releasedByPayment(student.id, group.id, date);
    const delta = (k: 'credit' | 'moved') =>
      Math.round((after[k] - before[k]) * 100) / 100;
    const overpaid = Math.max(0, delta('credit') + delta('moved'));

    // "Qaytarish" tanlansa — qarzlarga o'tmay qolgan qism qaytarilgan deb
    // belgilanadi (qarzi bor o'quvchiga pul qaytmaydi).
    let refunded = 0;
    if (overpayment === OverpaymentMode.REFUND && overpaid > 0) {
      const waiting = await this.paymentsService.studentCreditBalance(
        student.id,
      );
      const amount = Math.min(overpaid, waiting);
      if (amount > 0) {
        refunded = (
          await this.paymentsService.refundStudentCredit(student.id, amount)
        ).refunded;
      }
    }
    const carry = {
      carried: Math.round((overpaid - refunded) * 100) / 100,
      applied: Math.max(0, delta('moved')),
      waiting: await this.paymentsService.studentCreditBalance(student.id),
    };
    return {
      studentId: student.id,
      groupId: group.id,
      fromDate: date,
      overpayment,
      overpaidAmount: Math.round(overpaid * 100) / 100,
      refundedAmount: refunded,
      carriedAmount: carry.carried,
      appliedAmount: carry.applied,
      waitingAmount: carry.waiting,
    };
  }

  // ───────────────────────────── Ichki ─────────────────────────────

  private async load(organizationId: number, studentId: number) {
    const student = await this.studentRepo
      .createQueryBuilder('s')
      .leftJoinAndSelect('s.groups', 'g')
      .innerJoin('s.center', 'c')
      .where('s.id = :studentId', { studentId })
      .andWhere('c.organizationId = :organizationId', { organizationId })
      .getOne();
    if (!student) throw new NotFoundException("O'quvchi topilmadi");
    return student;
  }

  /** Hozirgi guruhi yoki to'lov qatori bor (sobiq) guruhi. */
  private async loadGroup(student: Student, groupId: number) {
    const own = (student.groups ?? []).some((g) => g.id === groupId);
    if (!own) {
      const [row] = await this.studentRepo.query(
        `SELECT 1 FROM "payments" WHERE "studentId" = $1 AND "groupId" = $2 LIMIT 1`,
        [student.id, groupId],
      );
      if (!row) {
        throw new ValidationException({
          groupId: "O'quvchi bu guruhda o'qimagan",
        });
      }
    }
    const group = await this.groupRepo.findOne({
      where: { id: groupId },
      relations: ['schedules'],
    });
    if (!group) throw new NotFoundException('Guruh topilmadi');
    return group;
  }

  private currentMonth(): string {
    return dayjs().tz(TZ).startOf('month').format('YYYY-MM-01');
  }

  private minDate(): string {
    return dayjs(this.currentMonth())
      .subtract(MAX_MONTHS_BACK, 'month')
      .format('YYYY-MM-01');
  }

  /** O'quvchi faollashgan kun (chegaradan oldin bo'lsa — chegara). */
  private defaultFromDate(student: Student): string {
    const today = this.groupFees.today();
    if (!student.activatedAt) return this.currentMonth();
    const date = dayjs(student.activatedAt).tz(TZ).format('YYYY-MM-DD');
    const min = this.minDate();
    if (date < min) return min;
    return date > today ? today : date;
  }

  private normalizeDate(value: string): string {
    const parsed = dayjs(value);
    if (!value || !parsed.isValid()) {
      throw new ValidationException({ fromDate: "Sana noto'g'ri" });
    }
    const date = parsed.format('YYYY-MM-DD');
    if (date > this.groupFees.today()) {
      throw new ValidationException({
        fromDate: "Sana bugundan keyin bo'lishi mumkin emas",
      });
    }
    if (date < this.minDate()) {
      throw new ValidationException({
        fromDate: `Sana ${this.minDate()} dan oldin bo'lishi mumkin emas`,
      });
    }
    return date;
  }

  private async assertHasPersonalFee(
    student: Student,
    group: Group,
    date: string,
  ) {
    if (!(await this.groupFees.hasFeeFrom(student.id, group.id, date))) {
      throw new BadRequestException(
        "Bu guruhda tanlangan sanadan keyin shaxsiy narx yo'q — guruh narxi allaqachon ishlatilmoqda",
      );
    }
  }

  /** Shu guruh qatorlaridan bo'shagan pul: kredit va boshqa qarzga o'tgani. */
  private async releasedByPayment(
    studentId: number,
    groupId: number,
    date: string,
  ): Promise<{ credit: number; moved: number }> {
    const [row] = await this.studentRepo.query(
      `SELECT COALESCE(SUM("creditAmount"), 0) AS "credit",
              COALESCE(SUM("transferredOutAmount"), 0) AS "moved"
         FROM "payments"
        WHERE "studentId" = $1 AND "groupId" = $2
          AND "forMonth" >= DATE_TRUNC('month', $3::date)`,
      [studentId, groupId, date],
    );
    return { credit: Number(row?.credit ?? 0), moved: Number(row?.moved ?? 0) };
  }
}
