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
 *  - O'QUVCHI hisobi (qarz, status, ko'chirish, qayta hisob, ortiqcha pul,
 *    Telegram) faqat `amountPaid` ni o'qiydi. Kutilayotgan chekni qarzdan
 *    alohida ayirish TAQIQLANADI (ikki marta ayiriladi).
 *  - USTOZ ustamasi esa avvalgidek faqat TASDIQLANGAN puldan (markaz egasi,
 *    2026-12-05): `amountPaid − tasdiqlanmagan qism` (`confirmedPaidSql`).
 *    Tasdiqlanganda ustama o'sha oy oyligiga qayta hisoblanadi.
 *  - Tasdiqlanmagan qism ko'chirish/kredit cheki bilan boshqa qatorga o'tsa,
 *    o'sha chekning `unconfirmedAmount` i bilan birga o'tadi; manba chek
 *    tasdiqlanganda `PaymentsService.syncUnconfirmed` uni 0 qiladi.
 *  - Ko'rinishda ham ("shundan tasdiq kutilmoqda") shu qism —
 *    `splitPaidForView` / `pendingPartSql`.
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
 * SQL: qatordagi tasdiqlanmagan pul (cheklanmagan): shu qatorning pending
 * cheklari + boshqa qatordan kelgan tasdiqlanmagan pul − bu qatordan boshqa
 * qatorga o'tkazilgan tasdiqlanmagan pul. `alias` — payments jadvali aliasi.
 */
export function unconfirmedRawSql(alias = 'p'): string {
  return `((SELECT COALESCE(SUM(pr.amount), 0) FROM payment_receipts pr
       WHERE pr."paymentId" = ${alias}.id AND pr.status = 'pending')
   + (SELECT COALESCE(SUM(pr."unconfirmedAmount"), 0) FROM payment_receipts pr
       WHERE pr."paymentId" = ${alias}.id AND pr.status <> 'rejected'
         AND pr."transferFromPaymentId" IS NOT NULL)
   - (SELECT COALESCE(SUM(pr."unconfirmedAmount"), 0) FROM payment_receipts pr
       WHERE pr."transferFromPaymentId" = ${alias}.id AND pr.status <> 'rejected'))`;
}

/**
 * SQL: qatordagi to'langan pulning hali tasdiqlanmagan qismi
 * (`amountPaid` dan oshmaydi). O'quvchi qarzidan AYIRILMAYDI — faqat ko'rinish
 * ("tasdiq kutilmoqda") va ustoz ustamasi uchun.
 */
export function pendingPartSql(alias = 'p'): string {
  return `LEAST(${alias}."amountPaid", GREATEST(0, ${unconfirmedRawSql(alias)}))`;
}

/** SQL: qatordagi TASDIQLANGAN to'langan pul — ustoz ustamasi shundan. */
export function confirmedPaidSql(alias = 'p'): string {
  return `(${alias}."amountPaid" - ${pendingPartSql(alias)})`;
}
