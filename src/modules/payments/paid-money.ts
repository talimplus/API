import { PaymentReceiptStatus } from '@/modules/payments/entities/payment-receipt.entity';

/**
 * "TO'LANGAN PUL" — YAGONA QOIDA (2026-12-05, markaz egasi).
 *
 * Kassir (reception, ruxsati bor har qanday xodim) o'quvchidan pulni olib chek
 * yozgan zahoti — pul TO'LANGAN. Tasdiqlash (`pending → confirmed`) faqat ichki
 * nazorat: rahbar kassadagi pulni qabul qilib oldi. Tasdiqlanmagan pul uchun
 * pulni olgan xodim javobgar (kamomad uning bo'ynida — xodim sahifasi va
 * "Tasdiqlash kutilmoqda" sahifasidagi "Kim qo'lida" bloki).
 *
 * Shuning uchun:
 *  - `payments.amountPaid` = rad etilmagan (`pending` + `confirmed`) cheklar
 *    puli (minus boshqa joyga o'tgan / kredit / qaytarilgan qism). U chek
 *    yozilganda darhol oshadi, chek rad etilganda kamayadi; tasdiqlash pulga
 *    TEGMAYDI.
 *  - Qarz, status, ko'chirish, qayta hisob, ustoz ustamasi, hisobotlar,
 *    Telegram — hammasi faqat `amountPaid` ni o'qiydi. Kutilayotgan chekni
 *    qarzdan alohida ayirish TAQIQLANADI (ikki marta ayiriladi).
 *  - Kutilayotgan chek summasi faqat KO'RINISH uchun: "shundan tasdiq
 *    kutilmoqda" — `splitPaidForView` / `pendingPartSql`.
 */
export const COUNTED_RECEIPT_STATUSES: PaymentReceiptStatus[] = [
  PaymentReceiptStatus.PENDING,
  PaymentReceiptStatus.CONFIRMED,
];

/** Chek puli to'langan hisoblanadimi (rad etilmagan bo'lsa — ha). */
export function isCountedReceipt(
  status: PaymentReceiptStatus | string,
): boolean {
  return status !== PaymentReceiptStatus.REJECTED;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Qatordagi to'langan pulni ko'rinish uchun ikkiga ajratadi: admin tasdiqlagan
 * va hali tasdiq kutayotgan qism. Kutilayotgan qism `amountPaid` dan oshmaydi
 * (pulning bir qismi ko'chirish bilan boshqa guruhga o'tgan bo'lishi mumkin).
 */
export function splitPaidForView(
  amountPaid: number,
  pendingReceiptsSum: number,
): { confirmed: number; pending: number } {
  const paid = Math.max(0, Number(amountPaid ?? 0));
  const pending = round2(
    Math.min(paid, Math.max(0, Number(pendingReceiptsSum ?? 0))),
  );
  return { confirmed: round2(paid - pending), pending };
}

/**
 * SQL: qatordagi to'langan pulning hali tasdiq kutayotgan qismi
 * (`LEAST(amountPaid, pending cheklar)`). Faqat KO'RINISH uchun —
 * qarzdan ayirilmaydi. `alias` — payments jadvali aliasi.
 */
export function pendingPartSql(alias = 'p'): string {
  return `LEAST(${alias}."amountPaid", (SELECT COALESCE(SUM(pr.amount), 0)
      FROM payment_receipts pr
     WHERE pr."paymentId" = ${alias}.id AND pr.status = 'pending'))`;
}
