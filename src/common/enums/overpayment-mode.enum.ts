/**
 * Qayta hisoblashda ortiqcha to'langan pulning boshqa qarzlarga o'tmay qolgan
 * qismi bilan nima qilinadi (avval doim qarzlarga o'tadi).
 */
export enum OverpaymentMode {
  /** Kassir pulni qaytardi (`refundedAmount`, kassadan chiqadi). */
  REFUND = 'refund',
  /** Kredit bo'lib qoladi (`creditAmount` → keyingi oylar, ko'chirish cheki). */
  CARRY = 'carry',
}
