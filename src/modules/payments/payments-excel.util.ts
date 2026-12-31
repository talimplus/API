import * as ExcelJS from 'exceljs';

/** Excel'dagi bitta qator — markazning qog'oz daftari bilan bir xil ustunlar. */
export interface PaymentExcelRow {
  /** YYYY-MM — har oy alohida varaqda. */
  month: string;
  student: string;
  teacher: string;
  /** Chegirmasiz narx (o'quvchi darslari ulushida). */
  price: number;
  /** narx − to'lanishi kerak: chegirma + qo'lda chiqarilgan summa. */
  discount: number;
  paid: number;
  debt: number;
  /** Oxirgi to'lov sanasi, DD.MM.YYYY. */
  paidOn: string;
  checkNo: string;
  /** Davlat reestri oyi — "Imzo" ustunida "Reestr" yoziladi. */
  isRegistry: boolean;
  /** `paid` dan o'qituvchiga tegishli qism (foizi bo'yicha); qolgani — markazga. */
  teacherShare: number;
}

const MONTH_NAMES = [
  'YANVAR',
  'FEVRAL',
  'MART',
  'APREL',
  'MAY',
  'IYUN',
  'IYUL',
  'AVGUST',
  'SENTABR',
  'OKTABR',
  'NOYABR',
  'DEKABR',
];

const GREEN = 'FF00B050';
const BLACK = 'FF000000';
const WHITE = 'FFFFFFFF';
const GREY = 'FFD9D9D9';
const YELLOW = 'FFFFFF66';
const RED = 'FFE00000';
const MONEY_KEYS = ['price', 'discount', 'paid', 'debt'];

const fill = (argb: string): ExcelJS.Fill => ({
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb },
});

const THIN: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: BLACK },
};
const BORDER: Partial<ExcelJS.Borders> = {
  top: THIN,
  left: THIN,
  bottom: THIN,
  right: THIN,
};

/**
 * To'lovlar Excel fayli: № · Ism Familiya · Narxi · Cheg · Berdi · Qarz ·
 * T-sana · Kv-ya · Imzo. `teacherName` berilsa (o'qituvchi filtri) — ism
 * sarlavhada; berilmasa — alohida "O'qituvchi" ustuni.
 * Doim: Narxi − Cheg − Berdi = Qarz.
 */
export async function buildPaymentsWorkbook(
  rows: PaymentExcelRow[],
  opts: { teacherName: string | null; emptyMonth: string },
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.created = new Date();

  const byMonth = new Map<string, PaymentExcelRow[]>();
  for (const r of rows) {
    byMonth.set(r.month, [...(byMonth.get(r.month) ?? []), r]);
  }
  if (!byMonth.size) byMonth.set(opts.emptyMonth, []);

  for (const month of [...byMonth.keys()].sort()) {
    addMonthSheet(workbook, month, byMonth.get(month)!, opts.teacherName);
  }
  return Buffer.from((await workbook.xlsx.writeBuffer()) as ArrayBuffer);
}

function addMonthSheet(
  workbook: ExcelJS.Workbook,
  month: string,
  rows: PaymentExcelRow[],
  teacherName: string | null,
) {
  const [year, monthNo] = month.split('-').map(Number);
  const sheet = workbook.addWorksheet(`${MONTH_NAMES[monthNo - 1]} ${year}`, {
    views: [{ state: 'frozen', ySplit: 2 }],
  });

  const columns = [
    { header: '№', key: 'no', width: 6 },
    { header: 'Ism Familiya', key: 'student', width: 32 },
    ...(teacherName === null
      ? [{ header: "O'qituvchi", key: 'teacher', width: 26 }]
      : []),
    { header: 'Narxi', key: 'price', width: 14 },
    { header: 'Cheg', key: 'discount', width: 12 },
    { header: 'Berdi', key: 'paid', width: 14 },
    { header: 'Qarz', key: 'debt', width: 14 },
    { header: 'T-sana', key: 'paidOn', width: 13 },
    { header: 'Kv-ya', key: 'checkNo', width: 12 },
    { header: 'Imzo', key: 'sign', width: 14 },
  ];
  sheet.columns = columns.map(({ key, width }) => ({ key, width }));
  for (const key of MONEY_KEYS) sheet.getColumn(key).numFmt = '#,##0';

  const paint = (row: ExcelJS.Row, bg: string, fg?: string) => {
    for (let c = 1; c <= columns.length; c++) {
      const cell = row.getCell(c);
      cell.fill = fill(bg);
      cell.border = BORDER;
      if (fg) cell.font = { bold: true, color: { argb: fg } };
    }
  };

  const title = sheet.addRow({
    student: teacherName === null ? "To'lovlar" : `Mentor: ${teacherName}`,
    price: MONTH_NAMES[monthNo - 1],
    sign: year,
  });
  title.height = 26;
  paint(title, GREEN, WHITE);
  title.getCell('price').font = {
    bold: true,
    size: 14,
    color: { argb: WHITE },
  };
  title.alignment = { vertical: 'middle' };

  const header = sheet.addRow(columns.map((c) => c.header));
  paint(header, BLACK, WHITE);

  rows.forEach((r, index) => {
    const row = sheet.addRow({
      no: index + 1,
      ...r,
      sign: r.isRegistry ? 'Reestr' : '',
    });
    paint(row, index % 2 ? WHITE : GREY);
    if (r.discount > 0) row.getCell('discount').fill = fill(YELLOW);
    const debt = row.getCell('debt');
    debt.fill = fill(r.debt > 0 ? RED : GREEN);
    if (r.debt > 0) debt.font = { bold: true, color: { argb: WHITE } };
  });
  if (rows.length) {
    sheet.autoFilter = {
      from: { row: 2, column: 1 },
      to: { row: 2 + rows.length, column: columns.length },
    };
  }

  const sum = (pick: (r: PaymentExcelRow) => number) =>
    rows.reduce((total, r) => total + pick(r), 0);
  const total = sheet.addRow({
    student: 'Jami',
    price: sum((r) => r.price),
    discount: sum((r) => r.discount),
    paid: sum((r) => r.paid),
    debt: sum((r) => r.debt),
  });
  paint(total, GREEN, WHITE);

  // Berdi = Mentor + Markaz.
  const paid = sum((r) => r.paid);
  const mentor = Math.round(sum((r) => r.teacherShare));
  paint(sheet.addRow({ student: 'Mentor', paid: mentor }), GREEN, WHITE);
  paint(sheet.addRow({ student: 'Markaz', paid: paid - mentor }), GREEN, WHITE);
}
