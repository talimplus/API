import { paymentMoneyView } from '@/modules/payments/paid-money';

/**
 * Qoida: kassa qarzi = pending cheklar, "To'langan" = confirmed cheklar,
 * o'quvchidan olinishi kerak = amountDue − (pending + confirmed).
 * `amountPaid` = rad etilmagan (pending + confirmed) cheklar puli.
 */
describe('paymentMoneyView', () => {
  const view = (due: number, confirmed: number, pending: number) =>
    paymentMoneyView(due, confirmed + pending, pending);

  it('(a) faqat pending — prod payment 2664', () => {
    const v = view(285000, 0, 85000);
    expect(v.confirmedAmount).toBe(0);
    expect(v.cashDebt).toBe(85000);
    expect(v.pendingAmount).toBe(85000);
    expect(v.payableNow).toBe(200000);
  });

  it('(b) faqat confirmed', () => {
    const v = view(300000, 120000, 0);
    expect(v.confirmedAmount).toBe(120000);
    expect(v.cashDebt).toBe(0);
    expect(v.payableNow).toBe(180000);
  });

  it('(c) aralash — prod payment 1934', () => {
    const v = view(184615.38, 153846.15, 30769.23);
    expect(v.confirmedAmount).toBe(153846.15);
    expect(v.cashDebt).toBe(30769.23);
    expect(v.payableNow).toBe(0);
  });

  it('(c2) aralash, qisman to`langan', () => {
    const v = view(500000, 100000, 50000);
    expect(v.confirmedAmount).toBe(100000);
    expect(v.cashDebt).toBe(50000);
    expect(v.payableNow).toBe(350000);
  });

  it('(d) chek yo`q', () => {
    const v = view(285000, 0, 0);
    expect(v.confirmedAmount).toBe(0);
    expect(v.cashDebt).toBe(0);
    expect(v.payableNow).toBe(285000);
  });

  it('(e) rad etilgan chek hisobga kirmaydi', () => {
    // 85 000 rad etildi: amountPaid ga ham, pending ga ham kirmaydi; 50 000 tasdiqlangan.
    const v = paymentMoneyView(285000, 50000, 0);
    expect(v.confirmedAmount).toBe(50000);
    expect(v.cashDebt).toBe(0);
    expect(v.payableNow).toBe(235000);
  });

  it('chekning bir qismi kreditga tushgan — prod payment 1956', () => {
    // pending chek 250 000, qarz 207 692.31, 42 307.69 creditAmount da.
    const v = paymentMoneyView(207692.31, 207692.31, 250000);
    expect(v.confirmedAmount).toBe(0);
    expect(v.pendingAmount).toBe(207692.31);
    expect(v.cashDebt).toBe(250000);
    expect(v.payableNow).toBe(0);
  });
});
