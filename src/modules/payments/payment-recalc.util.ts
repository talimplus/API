import { dayjs } from '@/shared/utils/dayjs';
import { PaymentStatus } from '@/modules/payments/entities/payment.entity';

/**
 * To'lov qatorlarini yaratish/qayta hisoblashdagi SOF qarorlar (DB'siz) —
 * `PaymentsService` shulardan foydalanadi, testlar ham shularni tekshiradi.
 *
 * Asosiy qoida (2026-11-30, student 666 hodisasi): to'lov qatori
 * `(studentId, groupId, forMonth)` uchun manba — **a'zolik oynalari**
 * (`student_group_enrollments`), junction (`students_groups_groups`) emas.
 * Junction faqat "hozir qaysi guruhda" ni biladi; oy ichida ko'chirilgan yoki
 * chiqqan guruhlar undan o'chadi, lekin o'sha oy uchun ularning qatori kerak.
 */

/** Bitta a'zolik oynasi guruh bilan (`joinedAt` inclusive, `leftAt` exclusive). */
export interface EnrollmentRange {
  groupId: number;
  joinedAt: string | Date;
  leftAt: string | Date | null;
}

function dateOnly(value: string | Date): string {
  if (typeof value === 'string') {
    const m = value.match(/^\d{4}-\d{2}-\d{2}/);
    if (m) return m[0];
  }
  return dayjs(value).format('YYYY-MM-DD');
}

/**
 * Oyna oy bilan kesishadimi: `joinedAt < keyingi oy boshi` VA
 * (`leftAt IS NULL` YOKI `leftAt > oy boshi`). `leftAt` exclusive — oyning
 * 1-sanasida chiqqan o'quvchi shu oyda o'qimagan.
 */
export function enrollmentOverlapsMonth(
  e: Pick<EnrollmentRange, 'joinedAt' | 'leftAt'>,
  forMonth: string,
): boolean {
  const monthStart = dayjs(forMonth).startOf('month').format('YYYY-MM-DD');
  const nextMonthStart = dayjs(forMonth)
    .startOf('month')
    .add(1, 'month')
    .format('YYYY-MM-DD');
  const joinedAt = dateOnly(e.joinedAt);
  const leftAt = e.leftAt ? dateOnly(e.leftAt) : null;
  return joinedAt < nextMonthStart && (!leftAt || leftAt > monthStart);
}

/** Shu oyga to'g'ri keladigan guruhlar (har biri bir marta, o'sish tartibida). */
export function enrolledGroupIdsForMonth(
  enrollments: EnrollmentRange[],
  forMonth: string,
): number[] {
  const ids = new Set<number>();
  for (const e of enrollments) {
    if (enrollmentOverlapsMonth(e, forMonth)) ids.add(Number(e.groupId));
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * `fromMonth` (YYYY-MM-01) dan keyingi istalgan oy bilan kesishgan oynalar
 * guruhlari. `fromMonth` berilmasa — barcha guruhlar.
 */
export function enrolledGroupIdsSince(
  enrollments: EnrollmentRange[],
  fromMonth?: string | null,
): number[] {
  const from = fromMonth
    ? dayjs(fromMonth).startOf('month').format('YYYY-MM-DD')
    : null;
  const ids = new Set<number>();
  for (const e of enrollments) {
    const leftAt = e.leftAt ? dateOnly(e.leftAt) : null;
    if (from && leftAt && leftAt <= from) continue;
    ids.add(Number(e.groupId));
  }
  return [...ids].sort((a, b) => a - b);
}

/**
 * The group has lessons-range overlap with the month: `startDate` is on or
 * before the month's last day and `endDate` (inclusive) is on or after its
 * first day. A month outside the group's dates has nothing to bill, so its
 * empty row may be deleted even when an enrollment window is still open.
 */
export function groupRunsInMonth(
  group: { startDate?: string | Date | null; endDate?: string | Date | null },
  forMonth: string,
): boolean {
  const first = dayjs(forMonth).startOf('month').format('YYYY-MM-DD');
  const last = dayjs(forMonth).endOf('month').format('YYYY-MM-DD');
  if (group.startDate && dateOnly(group.startDate) > last) return false;
  if (group.endDate && dateOnly(group.endDate) < first) return false;
  return true;
}

export function paymentStatusFor(paid: number, due: number): PaymentStatus {
  if (paid >= due) return PaymentStatus.PAID;
  if (paid > 0) return PaymentStatus.PARTIAL;
  return PaymentStatus.UNPAID;
}

/**
 * Pul izi umuman yo'q qator: qarz ham, to'langan/qaytarilgan/ko'chirilgan/
 * kredit pul ham 0. Bunday qator status `paid` (0/0) bo'lsa ham qayta
 * hisoblanadi — masalan tekin oy qisqartirilganda yana qarz paydo bo'lishi kerak.
 */
export function isMoneylessPaymentRow(p: {
  amountDue?: unknown;
  amountPaid?: unknown;
  refundedAmount?: unknown;
  transferredOutAmount?: unknown;
  creditAmount?: unknown;
}): boolean {
  return (
    Number(p.amountDue ?? 0) === 0 &&
    Number(p.amountPaid ?? 0) === 0 &&
    Number(p.refundedAmount ?? 0) === 0 &&
    Number(p.transferredOutAmount ?? 0) === 0 &&
    Number(p.creditAmount ?? 0) === 0
  );
}

export enum RecalcRowAction {
  /** Qator o'chiriladi. */
  DELETE = 'delete',
  /** Qator qoladi (o'z `id`, cheklari bilan), faqat raqamlari yangilanadi. */
  UPDATE = 'update',
}

/**
 * Qayta hisoblashda dars qolmagan (`noLessons`) qator bilan nima qilinadi.
 *
 * - Pul yoki BIRORTA chek (rad etilgani ham — `ON DELETE CASCADE` uni ham
 *   o'chirardi) bo'lsa — hech qachon o'chirilmaydi.
 * - `keepEnrolledRows` (o'quvchi profili: tekin oy, chegirma, shaxsiy narx):
 *   shu oyga a'zolik oynasi bor qator ham o'chirilmaydi — qarz 0 bo'lib
 *   qoladi va parametr qaytarilsa o'sha qatorning o'zi yangilanadi. Faqat
 *   oyna umuman yo'q qator o'chadi.
 * - Aks holda (guruh erta yopildi, pauza) — eski xatti-harakat: o'chadi.
 */
export function decideRecalcRowAction(args: {
  noLessons: boolean;
  amountPaid: number;
  hasReceipts: boolean;
  hasEnrollment: boolean;
  keepEnrolledRows?: boolean;
}): RecalcRowAction {
  if (!args.noLessons) return RecalcRowAction.UPDATE;
  if (args.amountPaid !== 0 || args.hasReceipts) return RecalcRowAction.UPDATE;
  if (args.keepEnrolledRows && args.hasEnrollment) {
    return RecalcRowAction.UPDATE;
  }
  return RecalcRowAction.DELETE;
}
