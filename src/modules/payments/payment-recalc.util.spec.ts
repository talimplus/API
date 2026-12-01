import { PaymentStatus } from '@/modules/payments/entities/payment.entity';
import {
  RecalcRowAction,
  decideRecalcRowAction,
  enrolledGroupIdsForMonth,
  enrolledGroupIdsSince,
  enrollmentOverlapsMonth,
  groupRunsInMonth,
  isMoneylessPaymentRow,
  paymentStatusFor,
} from '@/modules/payments/payment-recalc.util';

// Student 666 (prod, org 38): oktyabrda 2 marta ko'chirilgan.
const STUDENT_666 = [
  { groupId: 154, joinedAt: '2026-10-01', leftAt: '2026-10-21' },
  { groupId: 196, joinedAt: '2026-10-21', leftAt: '2026-10-23' },
  { groupId: 155, joinedAt: '2026-10-23', leftAt: null },
];

describe('payment-recalc.util', () => {
  describe('enrollmentOverlapsMonth', () => {
    it('joinedAt inclusive, leftAt exclusive', () => {
      const w = { joinedAt: '2026-10-21', leftAt: '2026-11-01' };
      expect(enrollmentOverlapsMonth(w, '2026-10-01')).toBe(true);
      // 1-noyabrda chiqqan — noyabrda o'qimagan.
      expect(enrollmentOverlapsMonth(w, '2026-11-01')).toBe(false);
      // Oyning oxirgi kuni qo'shilgan — shu oyga tegadi.
      expect(
        enrollmentOverlapsMonth(
          { joinedAt: '2026-10-31', leftAt: null },
          '2026-10-01',
        ),
      ).toBe(true);
      expect(
        enrollmentOverlapsMonth(
          { joinedAt: '2026-11-01', leftAt: null },
          '2026-10-01',
        ),
      ).toBe(false);
    });

    it('Date obyektini ham qabul qiladi', () => {
      expect(
        enrollmentOverlapsMonth(
          { joinedAt: new Date('2026-10-05T00:00:00'), leftAt: null },
          '2026-10-01',
        ),
      ).toBe(true);
    });
  });

  describe('enrolledGroupIdsForMonth', () => {
    it("oy ichida 2 marta ko'chirilgan: oktyabrda 3 ta guruh", () => {
      expect(enrolledGroupIdsForMonth(STUDENT_666, '2026-10-01')).toEqual([
        154, 155, 196,
      ]);
    });

    it('keyingi oyda faqat ochiq oyna', () => {
      expect(enrolledGroupIdsForMonth(STUDENT_666, '2026-11-01')).toEqual([
        155,
      ]);
    });

    it("a'zolikdan oldingi oy — bo'sh", () => {
      expect(enrolledGroupIdsForMonth(STUDENT_666, '2026-09-01')).toEqual([]);
    });
  });

  describe('enrolledGroupIdsSince', () => {
    it('yopilgan oynalar ham oynaga tegsa olinadi', () => {
      expect(enrolledGroupIdsSince(STUDENT_666, '2026-09-01')).toEqual([
        154, 155, 196,
      ]);
      expect(enrolledGroupIdsSince(STUDENT_666, '2026-10-01')).toEqual([
        154, 155, 196,
      ]);
    });

    it('oyna boshidan oldin yopilgan guruh olinmaydi', () => {
      expect(enrolledGroupIdsSince(STUDENT_666, '2026-11-01')).toEqual([155]);
      expect(enrolledGroupIdsSince(STUDENT_666, null)).toEqual([154, 155, 196]);
    });
  });

  describe('decideRecalcRowAction', () => {
    const noLessons = {
      noLessons: true,
      amountPaid: 0,
      hasReceipts: false,
      hasEnrollment: true,
    };

    it('darsi bor qator har doim yangilanadi', () => {
      expect(decideRecalcRowAction({ ...noLessons, noLessons: false })).toBe(
        RecalcRowAction.UPDATE,
      );
    });

    it("tekin oy: a'zoligi bor qator o'chirilmaydi (keepEnrolledRows)", () => {
      expect(
        decideRecalcRowAction({ ...noLessons, keepEnrolledRows: true }),
      ).toBe(RecalcRowAction.UPDATE);
    });

    it("a'zoligi umuman yo'q va cheksiz qator o'chadi", () => {
      expect(
        decideRecalcRowAction({
          ...noLessons,
          hasEnrollment: false,
          keepEnrolledRows: true,
        }),
      ).toBe(RecalcRowAction.DELETE);
    });

    it("cheki bor qator (rad etilgani ham) hech qachon o'chmaydi", () => {
      expect(
        decideRecalcRowAction({
          ...noLessons,
          hasEnrollment: false,
          hasReceipts: true,
        }),
      ).toBe(RecalcRowAction.UPDATE);
    });

    it("pul tushgan qator o'chmaydi", () => {
      expect(
        decideRecalcRowAction({
          ...noLessons,
          hasEnrollment: false,
          amountPaid: 10000,
        }),
      ).toBe(RecalcRowAction.UPDATE);
    });

    it("guruh darajasidagi eski xatti-harakat (keepEnrolledRows yo'q) — o'chadi", () => {
      expect(decideRecalcRowAction(noLessons)).toBe(RecalcRowAction.DELETE);
    });

    it("666: freeMonths oktyabrni yopganda 3 ta qatorning birortasi o'chmaydi", () => {
      const actions = enrolledGroupIdsForMonth(STUDENT_666, '2026-10-01').map(
        () =>
          decideRecalcRowAction({
            noLessons: true,
            amountPaid: 0,
            hasReceipts: false,
            hasEnrollment: true,
            keepEnrolledRows: true,
          }),
      );
      expect(actions).toEqual([
        RecalcRowAction.UPDATE,
        RecalcRowAction.UPDATE,
        RecalcRowAction.UPDATE,
      ]);
    });
  });

  describe('paymentStatusFor', () => {
    it("amountPaid va yangi amountDue bo'yicha", () => {
      expect(paymentStatusFor(0, 100)).toBe(PaymentStatus.UNPAID);
      expect(paymentStatusFor(50, 100)).toBe(PaymentStatus.PARTIAL);
      expect(paymentStatusFor(100, 100)).toBe(PaymentStatus.PAID);
      // Tekin oy: 0/0 — paid; qaytarilganda yana unpaid.
      expect(paymentStatusFor(0, 0)).toBe(PaymentStatus.PAID);
      // Chegirmadan keyin qarz kamaydi, to'langan qism qoldi.
      expect(paymentStatusFor(10000, 51230.77)).toBe(PaymentStatus.PARTIAL);
    });
  });

  describe('isMoneylessPaymentRow', () => {
    it("faqat pul izi umuman yo'q 0/0 qator", () => {
      expect(isMoneylessPaymentRow({ amountDue: '0', amountPaid: '0' })).toBe(
        true,
      );
      expect(
        isMoneylessPaymentRow({
          amountDue: 0,
          amountPaid: 0,
          refundedAmount: 5,
        }),
      ).toBe(false);
      expect(
        isMoneylessPaymentRow({
          amountDue: 0,
          amountPaid: 0,
          transferredOutAmount: '100',
        }),
      ).toBe(false);
      expect(isMoneylessPaymentRow({ amountDue: 100, amountPaid: 0 })).toBe(
        false,
      );
    });
  });

  describe('groupRunsInMonth', () => {
    it('group running through the month', () => {
      expect(
        groupRunsInMonth(
          { startDate: '2026-01-10', endDate: null },
          '2026-11-01',
        ),
      ).toBe(true);
    });
    it('group ended before the month → empty row may be deleted', () => {
      expect(
        groupRunsInMonth(
          { startDate: '2026-01-10', endDate: '2026-10-31' },
          '2026-11-01',
        ),
      ).toBe(false);
    });
    it('group ending mid-month still runs in that month', () => {
      expect(
        groupRunsInMonth(
          { startDate: '2026-01-10', endDate: '2026-11-15' },
          '2026-11-01',
        ),
      ).toBe(true);
    });
    it('group starting after the month does not run in it', () => {
      expect(
        groupRunsInMonth(
          { startDate: '2026-12-01', endDate: null },
          '2026-11-01',
        ),
      ).toBe(false);
    });
  });

  // Students 812/814/818 (prod, Nov 2026): rows created at 0 under a 100%
  // discount stayed 0/0 "paid" after the discount was removed, because the
  // org-wide recalculation skipped paid rows. A moneyless row is now repriced
  // by every recalculation, and kept (not deleted) while enrolled.
  it('regression 812: a 0/0 paid row is moneyless and kept while enrolled', () => {
    expect(
      isMoneylessPaymentRow({
        amountDue: 0,
        amountPaid: 0,
        refundedAmount: 0,
        transferredOutAmount: 0,
        creditAmount: 0,
      }),
    ).toBe(true);
    expect(
      decideRecalcRowAction({
        noLessons: true,
        amountPaid: 0,
        hasReceipts: false,
        hasEnrollment: true,
        keepEnrolledRows: true,
      }),
    ).toBe(RecalcRowAction.UPDATE);
  });
});
