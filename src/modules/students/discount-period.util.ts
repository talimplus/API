/**
 * Pure rules for `student_discount_periods` (no DB).
 *
 * A period covers `fromMonth <= month < toMonth` (toMonth EXCLUSIVE, NULL —
 * open-ended). Months are 'YYYY-MM-01'.
 */
export interface DiscountPeriodRange {
  fromMonth: string;
  toMonth: string | null;
  groupId: number | null;
}

/** The period applies to `forMonth` ('YYYY-MM-01'). */
export function periodCoversMonth(
  p: Pick<DiscountPeriodRange, 'fromMonth' | 'toMonth'>,
  forMonth: string,
): boolean {
  return p.fromMonth <= forMonth && (!p.toMonth || p.toMonth > forMonth);
}

/**
 * First pair of periods that would stack on the same month of the same
 * group, or null. A period for all groups (groupId null) overlaps every group.
 */
export function findOverlappingPeriods<T extends DiscountPeriodRange>(
  periods: T[],
): [T, T] | null {
  for (let i = 0; i < periods.length; i++) {
    for (let j = i + 1; j < periods.length; j++) {
      const a = periods[i];
      const b = periods[j];
      const sameScope =
        a.groupId == null || b.groupId == null || a.groupId === b.groupId;
      const aEnd = a.toMonth ?? '9999-12-01';
      const bEnd = b.toMonth ?? '9999-12-01';
      if (sameScope && a.fromMonth < bEnd && b.fromMonth < aEnd) return [a, b];
    }
  }
  return null;
}
