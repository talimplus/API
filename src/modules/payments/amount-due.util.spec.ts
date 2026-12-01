import {
  computeAmountDueParts,
  proratedDiscountAmount,
  round2,
} from '@/modules/payments/amount-due.util';

describe('amount-due.util', () => {
  describe('computeAmountDueParts', () => {
    it('qisman oy + summa chegirma (student 666, g155, 2026-10)', () => {
      const r = computeAmountDueParts({
        baseMonthlyFee: 400000,
        lessonsPlanned: 13,
        lessonsBillable: 4,
        discountPercent: 0,
        discountAmount: 100000,
      });
      expect(r.amountDue).toBe(92307.69);
      expect(r.fullAmount).toBe(300000);
      expect(r.discountAmountApplied).toBe(30769.23);
    });

    it('qisman oy + summa chegirma (student 234, 2026-11)', () => {
      expect(
        computeAmountDueParts({
          baseMonthlyFee: 350000,
          lessonsPlanned: 17,
          lessonsBillable: 7,
          discountPercent: 0,
          discountAmount: 20000,
        }).amountDue,
      ).toBe(135882.35);
    });

    it('qisman oy + foiz chegirma (avvalgidek)', () => {
      expect(
        computeAmountDueParts({
          baseMonthlyFee: 400000,
          lessonsPlanned: 13,
          lessonsBillable: 4,
          discountPercent: 10,
        }).amountDue,
      ).toBe(round2(400000 * (4 / 13) * 0.9)); // 110769.23
    });

    it('qisman oy + foiz va summa birga', () => {
      const r = computeAmountDueParts({
        baseMonthlyFee: 400000,
        lessonsPlanned: 13,
        lessonsBillable: 4,
        discountPercent: 10,
        discountAmount: 50000,
      });
      // max(0, 400000 × 0.9 − 50000) × 4/13 = 310000 × 4/13
      expect(r.amountDue).toBe(95384.62);
      expect(r.fullAmount).toBe(310000);
    });

    it("to'liq oyda natija eski formula bilan bir xil", () => {
      expect(
        computeAmountDueParts({
          baseMonthlyFee: 370000,
          lessonsPlanned: 13,
          lessonsBillable: 13,
          discountPercent: 10,
          discountAmount: 20000,
        }).amountDue,
      ).toBe(313000);
    });

    it('summa narxdan katta — manfiy emas', () => {
      const r = computeAmountDueParts({
        baseMonthlyFee: 100000,
        lessonsPlanned: 10,
        lessonsBillable: 5,
        discountPercent: 50,
        discountAmount: 80000,
      });
      expect(r.amountDue).toBe(0);
      expect(r.fullAmount).toBe(0);
      expect(r.discountAmountApplied).toBe(25000); // 50 000 gacha × 5/10
    });

    it("qo'lda chiqarilgan summa oxirida ayiriladi", () => {
      expect(
        computeAmountDueParts({
          baseMonthlyFee: 400000,
          lessonsPlanned: 13,
          lessonsBillable: 4,
          discountPercent: 0,
          discountAmount: 100000,
          manualExcludedAmount: 2307.69,
        }).amountDue,
      ).toBe(90000);
    });

    it('chizilgan "asl narx" × ulush = amountDue (UI bir manbadan)', () => {
      const r = computeAmountDueParts({
        baseMonthlyFee: 350000,
        lessonsPlanned: 17,
        lessonsBillable: 7,
        discountPercent: 0,
        discountAmount: 20000,
      });
      expect(round2((r.fullAmount * 7) / 17)).toBe(r.amountDue);
    });

    it("rejada dars yo'q — 0", () => {
      expect(
        computeAmountDueParts({
          baseMonthlyFee: 400000,
          lessonsPlanned: 0,
          lessonsBillable: 0,
          discountPercent: 0,
          discountAmount: 100000,
        }).amountDue,
      ).toBe(0);
    });
  });

  describe('proratedDiscountAmount', () => {
    it('saqlangan dars sanoqlaridan', () => {
      expect(proratedDiscountAmount(100000, 4, 13)).toBe(30769.23);
      expect(proratedDiscountAmount(20000, 17, 17)).toBe(20000);
      expect(proratedDiscountAmount(0, 4, 13)).toBe(0);
      expect(proratedDiscountAmount(20000, 0, 0)).toBe(0);
    });
  });
});
