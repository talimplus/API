import {
  findOverlappingPeriods,
  periodCoversMonth,
} from '@/modules/students/discount-period.util';

const p = (
  fromMonth: string,
  toMonth: string | null,
  groupId: number | null,
) => ({
  fromMonth,
  toMonth,
  groupId,
});

describe('periodCoversMonth (toMonth exclusive)', () => {
  it('Oct → Nov covers only October', () => {
    const per = p('2026-10-01', '2026-11-01', null);
    expect(periodCoversMonth(per, '2026-09-01')).toBe(false);
    expect(periodCoversMonth(per, '2026-10-01')).toBe(true);
    expect(periodCoversMonth(per, '2026-11-01')).toBe(false);
  });

  it('open-ended period covers every later month', () => {
    expect(periodCoversMonth(p('2026-10-01', null, null), '2027-05-01')).toBe(
      true,
    );
  });

  // Student 891 (prod): October 100% for group 195, November 100% for all
  // groups — two 1-month periods, both months are free, nothing stacks.
  it('regression 891: back-to-back 1-month periods do not overlap', () => {
    const oct = p('2026-10-01', '2026-11-01', 195);
    const nov = p('2026-11-01', '2026-12-01', null);
    expect(periodCoversMonth(oct, '2026-10-01')).toBe(true);
    expect(periodCoversMonth(nov, '2026-11-01')).toBe(true);
    expect(periodCoversMonth(oct, '2026-11-01')).toBe(false);
    expect(findOverlappingPeriods([oct, nov])).toBeNull();
  });
});

describe('findOverlappingPeriods', () => {
  it('same group, shared month → overlap', () => {
    const a = p('2026-10-01', '2026-12-01', 5);
    const b = p('2026-11-01', '2027-01-01', 5);
    expect(findOverlappingPeriods([a, b])).toEqual([a, b]);
  });

  it('different groups never overlap', () => {
    expect(
      findOverlappingPeriods([
        p('2026-10-01', null, 5),
        p('2026-10-01', null, 6),
      ]),
    ).toBeNull();
  });

  it('an all-groups period overlaps a group period', () => {
    expect(
      findOverlappingPeriods([
        p('2026-10-01', null, null),
        p('2027-01-01', '2027-02-01', 6),
      ]),
    ).not.toBeNull();
  });

  it('open-ended period overlaps any later one', () => {
    expect(
      findOverlappingPeriods([
        p('2026-10-01', null, 5),
        p('2030-01-01', '2030-02-01', 5),
      ]),
    ).not.toBeNull();
  });
});
