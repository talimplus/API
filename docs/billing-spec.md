# Student billing — rules as implemented (audit of 2026-11-30)

Scope: how `payments.amountDue / lessonsPlanned / lessonsBillable / status` are
produced today, where each rule lives, and where code paths disagree.
Paths are relative to `learning-center-saas/src` unless noted.

## 1. The calculation (single path today)

Every amount is produced by `PaymentsService.computeMonthBilling`
(`modules/payments/payments.service.ts`), called by generation, recalculation,
transfer settlement and previews. Steps:

| Step | Rule | Where |
|---|---|---|
| Enrollment window | `student_group_enrollments`: `joinedAt` inclusive, `leftAt` exclusive. Windows overlapping the month are united; a month with no overlapping window bills 0. No window at all → legacy `students_groups_groups.joinedAt` as lower bound. | `resolveEnrollmentWindow`, `enrollments.service.ts` (`pickWindowForMonth`, `windowsForMonth`) |
| Active start | `max(month start, activatedAt‖createdAt, group.startDate, joinedAt)` (Tashkent day; timestamps are stored in UTC) | `computeStudentActiveStartForMonth` |
| Active end | earliest of `students.stoppedAt` (only while the student is stopped; cleared on reactivation), `payments.plannedStudyUntilDate + 1`, `leftAt` | `resolveActiveEndExclusive` |
| Planned lessons | whole calendar month on the schedule valid for each day (`group_schedule_periods`: latest `fromDate <= day`, else earliest; no periods → `group_schedule`), minus holidays (org-wide or the group's center) | `computeMonthLessonCounts` → `attendance/utils/lesson-dates.ts` |
| Billable lessons | planned ∩ `[group.startDate..endDate]` ∩ active window ∩ enrollment windows, minus paused days (`group_pauses`, inclusive), minus the free window | same |
| Free window | `students.freeMonths = N`: from the student's first lesson date across ALL enrollments (`max(joinedAt, group.startDate, activatedAt)`, earliest) for N calendar months: `[from, from + N months)`. The boundary month is prorated. | `resolveFreeWindow`, `freeWindowFrom` |
| Fee | personal fee for that group and day (`student_group_fees`, day precision, average when it changes mid-month) if > 0, else group fee for the month (`group_fee_periods`: latest `fromMonth <= month`, else earliest, else `groups.monthlyFee`) | `resolveBaseFeeForLessons`, `resolveGroupFeeForMonth` |
| Discount | base (`student_base_discounts`, per scope NULL and this group: latest `fromMonth <= month`, else **earliest**; no NULL-scope rows at all → `students.discountPercent/discountAmount`) **+** every period (`student_discount_periods`, `fromMonth <= month < toMonth`, i.e. **toMonth exclusive**, scope NULL or this group). Percents add up (capped at 100, logged), amounts add up. An amount not tied to a group is taken once per month, on the student's primary group (window covering the whole month first, then earliest `joinedAt`, then lowest id). | `resolveDiscountForMonth`, `resolveBaseDiscountForMonth`, `pickBaseDiscountForMonth`, `primaryGroupForMonth` |
| Registry | lessons on registry days are paid by the state: removed from the student's share, `registryAmount = group fee × registryLessons / planned` | `registryPeriods.registryDayChecker` |
| Amount | `max(0, fee × (1 − pct/100) − amount) × selfBillable / planned − manualExcludedAmount`, rounded to 0.01 (since 2026-11-30; before, a fixed amount was applied only to full months) | `amount-due.util.ts` |
| Status | `paid` if `amountPaid >= amountDue`, `partial` if `amountPaid > 0`, else `unpaid` | `statusFor` |

## 2. Who writes payment rows

| Path | What it does | Notes |
|---|---|---|
| `ensurePaymentsForStudents` (cron 00:10, nightly `syncOpenPayments`, student/group edits) | INSERT missing `(student, group, month)` rows, `ON CONFLICT DO NOTHING`; groups = junction ∪ enrollment windows (since 2026-11-30) | does not pass the active-end boundary; new non-registry rows are created `unpaid` even when `amountDue = 0` (the next recalculation flips them to `paid`) |
| `recalcOpenPaymentRows` | updates rows in place; non-`paid` rows only, unless `includePaid` / `force`; a `paid` row is repriced only when its lessons go down | rows with no lessons and no money/receipts are deleted, except in student-scoped recalcs where a row with an enrollment in that month is kept at 0 (since 2026-11-30) |
| `recalculateOpenPaymentsForStudent` | discount CRUD, freeMonths, personal fee, groups change, referral, reactivation | includes 0/0 `paid` rows (since 2026-11-30) |
| `recalculateOpenPaymentsForOrganization` / nightly sync / `POST /payments/recalculate` | 3-month window | **excludes 0/0 `paid` rows** |
| `recalculateOpenPaymentsForGroup` | group dates/schedule/fee/pause changes | excludes 0/0 `paid` rows unless `includePaid` |
| `rebillAfterBackdating` | backdating, clearing a discount, current-month personal fee, registry | `force` — reprices `paid` rows too |
| `settlePaymentsForTransfer` | transfer: old group up to `leftAt` (paid rows too), surplus → transfer receipt or refund | separate loop with its own delete rule |
| `recalcPaymentForAttendanceChange` | only `lessonsExcused` (info) | never changes money |

## 3. Disagreements found

| # | Where | Disagreement | Impact in prod |
|---|---|---|---|
| D1 | nightly sync / group recalcs vs student recalcs | 0/0 `paid` rows are refreshed only by student-scoped recalcs. A row created while a 100% discount was active stays at 0 after the discount is removed or the schedule changes. | 4 rows under-billed by 1,033,333 UZS (students 812, 814, 818); 14 rows with stale lesson counts (amount 0) |
| D2 | `pickBaseDiscountForMonth` | Months before the first base row use the EARLIEST row, so a discount whose first row is in the future applies backwards. A baseline row is normally written, which hides this. | 0 rows today |
| D3 | backend vs frontend | `toMonth` is exclusive everywhere in the backend and in `student-discount.ts:65`, but the form label "Tugashi"/"Конец" and the timeline read as inclusive. | 53 of 59 periods are 1-month (`toMonth = fromMonth + 1`); intent unknown |
| D4 | `ensure*` vs `recalc*` | generation does not apply `stoppedAt` / `plannedStudyUntilDate`; recalculation does | none (only ACTIVE students get new rows) |
| D5 | status `finished` | closes no enrollment window (unlike `stopped`), so billing continues past the finish date | student 775 (still billed in November), student 618 (`stopped`, open window, no `stoppedAt`) |
| D6 | lesson overrides | `attendance_lesson_overrides` (cancelled/moved lessons) change the journal but not billing | 0 rows today |
| D7 | debt definitions | Statistics, group members, salary details and the frontend subtract pending receipts. Telegram reminders (`telegram-notifier.service.ts:231`), the teacher dashboard (`teacher-debt` SQL), transfer preview and `groupMoneyOf` do not. `statistics.service.ts:153` does not clamp at 0. | different debt figures for the same student on different pages |
| D8 | frontend | `PaymentCalcSummary.vue` shows only the percent; the calculate response has no `discountAmount` | an amount discount is invisible in that dialog |
| D9 | validation | percent XOR amount is enforced for periods and `baseDiscounts`, but not for the legacy `discountPercent` + `discountAmount` on `POST/PUT /students` | 0 rows today |
| D10 | validation | overlapping periods are allowed silently; an amount above the fee is not checked (capped at runtime) | 0 rows today |
| D11 | transfer | a group-scoped discount stays on the old group; nothing moves it to the new one | student 831 (group 182 discount, left 2026-11-25) |
| D12 | legacy columns | `students.discountPercent/discountAmount` are the money source for students with no NULL-scope base row; elsewhere they are "last entered" copies | 85 students depend on the columns only |
| D13 | docs | CLAUDE.md §6.3 code block, `payment.entity.ts:127` and `create-student.dto.ts:166` describe the old formula ("amount only on full months") | — |
| D14 | data | group 150's price is 370 (from 2026-10); its students are billed through personal fees | any student in group 150 without a personal fee would be billed 256 UZS |
| D15 | imported rows | rows created by the one-off import (`createdAt` = midnight on the 1st) hold imported amounts and do not follow the rules | 859 rows, 97 differ (all paid) |

## 4. Decisions and fixes (2026-12-01)

The center owner asked for the correct behavior without going through each
question; scope is org 38 (the other organizations are test accounts).

| # | Decision | Status |
|---|---|---|
| D1 | Every recalculation (nightly sync, group, student) reprices 0/0 `paid` rows. A row with no lessons is kept at 0 (not deleted) while the student has an enrollment window in that month and the group runs in it (`groupRunsInMonth`). | fixed |
| D2 | Kept on purpose: `initGroupDiscount` writes the current month and relies on the earliest row for a backdated start. | no change |
| D3 | `toMonth` stays exclusive; the form shows a hint ("Oct → Nov = October only"). | fixed (hint) |
| D4 | Only ACTIVE students get new rows; recalculation applies the stop boundary. | no change |
| D5 | `finished` closes every open window on the chosen date (default today; past allowed). If the student attended a lesson on or after it, the window closes the day after the last attended lesson. | fixed |
| D6 | Lesson overrides stay out of billing. | no change |
| D7 | Telegram debt reminders subtract pending receipts (money handed to reception). Statistics keep both figures (`remainingAmount`, `collectableAmount`). | fixed |
| D8 | `PUT /payments/calculate/:id` returns `discountAmountMonthly` / `discountAmountApplied`; the dialog shows them. | fixed |
| D9 | Legacy `discountPercent` + `discountAmount` together → 422. | fixed |
| D10 | Overlapping periods for the same group → 422 (`findOverlappingPeriods`). An amount above the fee is still capped at runtime. | fixed (overlap) |
| D11 | A group-scoped discount stays with its group (discounts are tied to groups). | no change |
| D12 | Migration `1760000000082-LegacyDiscountToHistory` copies the columns into history; amounts do not change. Not run. | migration written |
| D13 | Formula comments updated (`payment.entity.ts`, `create-student.dto.ts`, `ResolvedDiscount`, CLAUDE.md §6.3). | fixed |
| D14 | Group 150 price 370 — data, to be corrected in the cabinet. | open (data) |
| D15 | Imported rows are org 27 (test). | not relevant |
| Q2 | Periods mode removes the permanent discount (usual month rule: this month if nothing paid yet, else next month). | fixed |
| Q11 | Rounding stays at 0.01. | no change |
| Q13 | Rows 812/814/818 (Nov) are repriced by the nightly sync after deploy. | via D1 |
| Q14/Q15 | Rows with money or in a month whose teacher salary is paid are listed by `scripts/payments-repair.ts`, never applied by it. | script |
