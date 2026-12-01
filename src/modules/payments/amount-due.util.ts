/**
 * Oylik qarz formulasi — YAGONA manba (2026-11-30).
 *
 *   to'liq oylik = max(0, narx × (1 − foiz/100) − summa)
 *   amountDue    = max(0, to'liq oylik × billable / planned − qo'lda chiqarilgan)
 *
 * Summadagi chegirma (`student_discount_periods.amount`,
 * `student_base_discounts.amount`) ham foiz kabi PROPORSIONAL: oy o'rtasida
 * qo'shilgan/chiqqan/ko'chirilgan o'quvchi chegirmaning darslar ulushini oladi.
 * Ilgari u faqat to'liq oyda qo'llanib, qisman oyda butunlay tashlab ketilardi.
 *
 * `PaymentsService.computeAmountDue` (pul), o'quvchi kartasi summary'si
 * (`fullAmount`, chizilgan "asl narx") va ro'yxatdagi chegirma yorlig'i
 * shu funksiyalardan hisoblaydi — UI boshqa raqam ko'rsatmaydi.
 */

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export interface AmountDueInput {
  /** Shu oy uchun amaldagi oylik narx (shaxsiy yoki guruh). */
  baseMonthlyFee: number;
  lessonsPlanned: number;
  /** To'lanadigan darslar (reestr/tekin darslarsiz). */
  lessonsBillable: number;
  discountPercent: number;
  /** so'm/oy — darslar ulushiga proporsional qo'llanadi. */
  discountAmount?: number;
  manualExcludedAmount?: number;
}

export interface AmountDueParts {
  /** Proratsiyasiz to'liq oylik (chegirmalar bilan, qo'lda chiqarishsiz). */
  fullAmount: number;
  amountDue: number;
  /** Shu qatorda amalda ayirilgan summadagi chegirma (proporsional). */
  discountAmountApplied: number;
}

export function computeAmountDueParts(input: AmountDueInput): AmountDueParts {
  const fee = Math.max(0, Number(input.baseMonthlyFee ?? 0));
  const planned = Number(input.lessonsPlanned ?? 0);
  if (!planned) {
    return { fullAmount: round2(fee), amountDue: 0, discountAmountApplied: 0 };
  }
  const ratio = Number(input.lessonsBillable ?? 0) / planned;
  const afterPercent = fee * (1 - Number(input.discountPercent ?? 0) / 100);
  // Summa narxdan oshib ketsa — narxgacha (manfiy oylik bo'lmaydi).
  const amountOff = Math.min(
    Math.max(0, Number(input.discountAmount ?? 0)),
    Math.max(0, afterPercent),
  );
  const fullAmount = Math.max(0, afterPercent - amountOff);
  const manual = Math.max(0, Number(input.manualExcludedAmount ?? 0));
  // = (narx×(1−foiz) − summa) × ulush. Amallar tartibi eski kod bilan bir xil
  // (avval proratsiya, keyin foiz) — summasiz qatorlar tiyinigacha o'zgarmaydi.
  const discounted =
    fee * ratio * (1 - Number(input.discountPercent ?? 0) / 100);
  return {
    fullAmount: round2(fullAmount),
    amountDue: round2(Math.max(0, discounted - amountOff * ratio - manual)),
    discountAmountApplied: round2(amountOff * ratio),
  };
}

/**
 * Narx qo'lda bo'lmagan joyda (to'lovlar ro'yxati) — saqlangan dars
 * sanoqlaridan summadagi chegirmaning shu qatorga tushgan qismi.
 */
export function proratedDiscountAmount(
  amount: number,
  lessonsBillable: number | null | undefined,
  lessonsPlanned: number | null | undefined,
): number {
  const a = Math.max(0, Number(amount ?? 0));
  const planned = Number(lessonsPlanned ?? 0);
  if (!a || !planned) return 0;
  return round2((a * Number(lessonsBillable ?? 0)) / planned);
}
