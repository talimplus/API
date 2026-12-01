-- ============================================================================
-- Billing audit (READ-ONLY, SELECT only) — 2026-11-30
--
-- Recomputes, for EVERY payment row, the expected lessonsPlanned /
-- lessonsBillable / amountDue / status from the billing rules, independently of
-- the backend code, and labels every disagreement with a category.
--
-- Rules implemented here (see docs/billing-spec.md for the full spec):
--   planned   = scheduled lessons in the calendar month (schedule history:
--               group_schedule_periods, falling back to group_schedule), minus
--               holidays (org-wide or the group's center).
--   billable  = planned lessons that are inside [group.startDate .. endDate],
--               >= student's active start (activation date, group start,
--               enrollment joinedAt), < stop boundary (students.stoppedAt),
--               inside an enrollment window overlapping the month
--               (joinedAt inclusive, leftAt exclusive), not paused, not inside
--               the free window (students.freeMonths, counted in calendar
--               months from the first lesson date across all enrollments).
--   fee       = group_fee_periods (latest fromMonth <= month, else earliest,
--               else groups.monthlyFee). Personal fee: approximated from
--               student_base_discounts.monthlyFee history (the real table,
--               student_group_fees, is not readable by the audit role) — rows
--               touched by a personal fee are labelled 'personal_fee_unverified'.
--   discount  = base (student_base_discounts; per scope NULL / this group:
--               latest fromMonth <= month, else earliest; no rows at all ->
--               students.discountPercent/discountAmount) + periods
--               (student_discount_periods, fromMonth <= month < toMonth,
--               groupId NULL or this group). Percents add up (cap 100); amounts
--               add up; an amount not tied to a group is taken only on the
--               student's primary group of the month.
--   amountDue = max(0, fee*(1-pct/100) - amount) * billable/planned - manualExcluded
--               (fixed-amount discount prorated — fix of 2026-11-30, not yet in prod).
--   status    = paid if amountPaid >= amountDue, partial if amountPaid > 0, else unpaid.
-- Not modelled: registry rows (state-paid lessons; tables not readable by the
-- audit role) -> 'registry_not_audited'; attendance_lesson_overrides (0 rows).
--
-- Usage: psql -X -f db/adhoc/2026-11-30-billing-audit.sql  (read-only role is enough)
-- The last SELECT returns one row per payment with a problem; change it to the
-- commented summary SELECT at the bottom for counts per category.
-- ============================================================================

WITH
pay AS (
  SELECT p.id, p."studentId", p."groupId", p."forMonth"::date AS m,
         (p."forMonth" + interval '1 month')::date AS m_next,
         (p."forMonth" + interval '1 month - 1 day')::date AS m_end,
         p.status::text AS status, p."amountDue"::numeric AS due, p."amountPaid"::numeric AS paid,
         p."refundedAmount"::numeric AS refunded, p."transferredOutAmount"::numeric AS moved_out,
         p."creditAmount"::numeric AS credit, p."manualExcludedAmount"::numeric AS manual,
         p."lessonsPlanned" AS pl_stored, p."lessonsBillable" AS bl_stored,
         p."isRegistry" AS is_registry, p."plannedStudyUntilDate" AS planned_until,
         s."centerId", c."organizationId" AS org,
         s.status::text AS student_status, s."freeMonths" AS free_months,
         -- timestamp columns hold UTC; the billing day is the Tashkent day
         (COALESCE(s."activatedAt", s."createdAt") AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tashkent')::date AS activated,
         (s."stoppedAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tashkent')::date AS stopped,
         g."startDate" AS g_start, g."endDate" AS g_end, g."centerId" AS g_center,
         g."monthlyFee"::numeric AS g_fee_copy,
         p."createdAt" AS created_at, s."monthlyFee"::numeric AS s_fee_copy
    FROM payments p
    JOIN students s ON s.id = p."studentId"
    JOIN centers  c ON c.id = s."centerId"
    LEFT JOIN groups g ON g.id = p."groupId"
),
-- ── enrollment windows ────────────────────────────────────────────────────
win AS (
  SELECT pay.id AS pid, e."joinedAt" AS j, e."leftAt" AS l,
         (e."joinedAt" < pay.m_next AND (e."leftAt" IS NULL OR e."leftAt" > pay.m)) AS overlaps
    FROM pay JOIN student_group_enrollments e
      ON e."studentId" = pay."studentId" AND e."groupId" = pay."groupId"
),
bounds AS (
  SELECT pay.id AS pid,
         COUNT(w.pid)                          AS n_windows,
         COUNT(w.pid) FILTER (WHERE w.overlaps) AS n_overlap,
         -- lower bound: min joinedAt of overlapping windows, else the last window's
         COALESCE(MIN(w.j) FILTER (WHERE w.overlaps),
                  (SELECT w2.j FROM win w2 WHERE w2.pid = pay.id ORDER BY w2.j DESC LIMIT 1),
                  (SELECT sg."joinedAt"::date FROM students_groups_groups sg
                    WHERE sg."studentsId" = pay."studentId" AND sg."groupsId" = pay."groupId" LIMIT 1)) AS joined_bound,
         CASE WHEN COUNT(w.pid) FILTER (WHERE w.overlaps) > 0 THEN
                CASE WHEN bool_or(w.l IS NULL) FILTER (WHERE w.overlaps) THEN NULL
                     ELSE MAX(w.l) FILTER (WHERE w.overlaps) END
              ELSE (SELECT w2.l FROM win w2 WHERE w2.pid = pay.id ORDER BY w2.j DESC LIMIT 1)
         END AS left_bound
    FROM pay LEFT JOIN win w ON w.pid = pay.id
   GROUP BY pay.id, pay."studentId", pay."groupId"
),
-- ── free window (students.freeMonths) ─────────────────────────────────────
free AS (
  SELECT s.id AS sid,
         MIN(GREATEST(e."joinedAt", COALESCE(g."startDate", e."joinedAt"),
                      (COALESCE(s."activatedAt", s."createdAt") AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Tashkent')::date)) AS f_from,
         s."freeMonths" AS n
    FROM students s
    JOIN student_group_enrollments e ON e."studentId" = s.id
    JOIN groups g ON g.id = e."groupId"
   WHERE s."freeMonths" > 0
   GROUP BY s.id, s."freeMonths"
),
-- ── lessons ───────────────────────────────────────────────────────────────
days AS (
  SELECT pay.id AS pid, d::date AS day
    FROM pay CROSS JOIN LATERAL generate_series(pay.m, pay.m_end, interval '1 day') d
   WHERE pay."groupId" IS NOT NULL
),
sched AS (
  SELECT days.pid, days.day
    FROM days JOIN pay ON pay.id = days.pid
   WHERE CASE
           WHEN EXISTS (SELECT 1 FROM group_schedule_periods p WHERE p."groupId" = pay."groupId") THEN
             EXISTS (SELECT 1 FROM jsonb_array_elements((
                       SELECT p.days FROM group_schedule_periods p WHERE p."groupId" = pay."groupId"
                        ORDER BY (p."fromDate" <= days.day) DESC,
                                 CASE WHEN p."fromDate" <= days.day THEN p."fromDate" END DESC NULLS LAST,
                                 p."fromDate" ASC LIMIT 1)) x
                      WHERE lower(x ->> 'day') = trim(lower(to_char(days.day, 'FMDay'))))
           ELSE
             EXISTS (SELECT 1 FROM group_schedule gs
                      WHERE gs."groupId" = pay."groupId"
                        AND lower(gs.day::text) = trim(lower(to_char(days.day, 'FMDay'))))
         END
     AND NOT EXISTS (SELECT 1 FROM holidays h
                      WHERE h."organizationId" = pay.org
                        AND (h."centerId" IS NULL OR h."centerId" = pay.g_center)
                        AND days.day BETWEEN h."fromDate" AND h."toDate")
),
lessons AS (
  SELECT pay.id AS pid,
         COUNT(sc.day) AS pl,
         COUNT(sc.day) FILTER (
           WHERE (pay.g_start IS NULL OR sc.day >= pay.g_start)
             AND (pay.g_end   IS NULL OR sc.day <= pay.g_end)
             AND sc.day >= pay.activated
             AND (b.joined_bound IS NULL OR sc.day >= b.joined_bound)
             AND (b.left_bound   IS NULL OR sc.day <  b.left_bound)
             AND (pay.stopped IS NULL OR sc.day < pay.stopped)
             AND (pay.planned_until IS NULL OR sc.day <= pay.planned_until)
             AND (b.n_overlap = 0 OR EXISTS (
                   SELECT 1 FROM win w WHERE w.pid = pay.id AND w.overlaps
                     AND sc.day >= w.j AND (w.l IS NULL OR sc.day < w.l)))
             AND NOT EXISTS (SELECT 1 FROM group_pauses gp
                              WHERE gp."groupId" = pay."groupId" AND sc.day BETWEEN gp."fromDate" AND gp."toDate")
             AND NOT (f.f_from IS NOT NULL AND sc.day >= f.f_from
                      AND sc.day < (f.f_from + make_interval(months => f.n))::date)
         ) AS bl,
         COUNT(sc.day) FILTER (
           WHERE f.f_from IS NOT NULL AND sc.day >= f.f_from
             AND sc.day < (f.f_from + make_interval(months => f.n))::date
         ) AS in_free_window
    FROM pay
    LEFT JOIN sched sc ON sc.pid = pay.id
    LEFT JOIN bounds b ON b.pid = pay.id
    LEFT JOIN free f   ON f.sid = pay."studentId"
   GROUP BY pay.id
),
-- ── fee ───────────────────────────────────────────────────────────────────
fee AS (
  SELECT pay.id AS pid,
         COALESCE((SELECT f."monthlyFee"::numeric FROM group_fee_periods f WHERE f."groupId" = pay."groupId"
                    ORDER BY (f."fromMonth" <= pay.m) DESC,
                             CASE WHEN f."fromMonth" <= pay.m THEN f."fromMonth" END DESC NULLS LAST,
                             f."fromMonth" ASC LIMIT 1), pay.g_fee_copy, 0) AS group_fee,
         (SELECT d."monthlyFee"::numeric FROM student_base_discounts d
           WHERE d."studentId" = pay."studentId" AND d."monthlyFee" IS NOT NULL
           ORDER BY (d."fromMonth" <= pay.m) DESC,
                    CASE WHEN d."fromMonth" <= pay.m THEN d."fromMonth" END DESC NULLS LAST,
                    d."fromMonth" ASC LIMIT 1) AS personal_fee_hist
    FROM pay
),
-- ── discounts ─────────────────────────────────────────────────────────────
base_scope AS (
  SELECT DISTINCT ON (pay.id, d."groupId")
         pay.id AS pid, d."groupId" AS scope, d.percent::numeric AS pct, d.amount::numeric AS amt,
         (d."fromMonth" > pay.m) AS future_fallback
    FROM pay JOIN student_base_discounts d
      ON d."studentId" = pay."studentId" AND (d."groupId" IS NULL OR d."groupId" = pay."groupId")
   ORDER BY pay.id, d."groupId", (d."fromMonth" <= pay.m) DESC,
            CASE WHEN d."fromMonth" <= pay.m THEN d."fromMonth" END DESC NULLS LAST, d."fromMonth" ASC
),
base_legacy AS (
  SELECT pay.id AS pid, NULL::int AS scope, s."discountPercent"::numeric AS pct,
         s."discountAmount"::numeric AS amt, false AS future_fallback
    FROM pay JOIN students s ON s.id = pay."studentId"
   WHERE NOT EXISTS (SELECT 1 FROM student_base_discounts d WHERE d."studentId" = pay."studentId" AND d."groupId" IS NULL)
),
periods AS (
  SELECT pay.id AS pid, d."groupId" AS scope, d.percent::numeric AS pct, d.amount::numeric AS amt, d.id AS period_id
    FROM pay JOIN student_discount_periods d
      ON d."studentId" = pay."studentId" AND (d."groupId" IS NULL OR d."groupId" = pay."groupId")
     AND d."fromMonth" <= pay.m AND (d."toMonth" IS NULL OR d."toMonth" > pay.m)
),
prim AS (
  SELECT pay.id AS pid, (
    SELECT e."groupId" FROM student_group_enrollments e
     WHERE e."studentId" = pay."studentId" AND e."joinedAt" <= pay.m_end
       AND (e."leftAt" IS NULL OR e."leftAt" > pay.m)
     ORDER BY (e."joinedAt" <= pay.m AND (e."leftAt" IS NULL OR e."leftAt" > pay.m_end)) DESC,
              e."joinedAt", e."groupId" LIMIT 1) AS g
    FROM pay
),
disc AS (
  SELECT pay.id AS pid,
         LEAST(100, COALESCE(SUM(x.pct), 0)) AS pct,
         COALESCE(SUM(CASE WHEN x.scope IS NOT NULL OR pr.g IS NULL OR pr.g = pay."groupId" THEN x.amt ELSE 0 END), 0) AS amt,
         COUNT(*) FILTER (WHERE x.kind = 'base' AND (x.pct > 0 OR x.amt > 0))   AS n_base,
         COUNT(*) FILTER (WHERE x.kind = 'period' AND (x.pct > 0 OR x.amt > 0)) AS n_period,
         bool_or(x.future_fallback AND (x.pct > 0 OR x.amt > 0))                 AS future_fallback,
         COALESCE(SUM(x.pct), 0) AS pct_raw
    FROM pay
    LEFT JOIN (
      SELECT pid, scope, pct, amt, future_fallback, 'base' AS kind FROM base_scope
      UNION ALL SELECT pid, scope, pct, amt, future_fallback, 'base' FROM base_legacy
      UNION ALL SELECT pid, scope, pct, amt, false, 'period' FROM periods
    ) x ON x.pid = pay.id
    LEFT JOIN prim pr ON pr.pid = pay.id
   GROUP BY pay.id
),
-- ── expected values ───────────────────────────────────────────────────────
exp AS (
  SELECT pay.*, l.pl, l.bl, l.in_free_window, b.n_windows, b.n_overlap,
         fe.group_fee, fe.personal_fee_hist,
         CASE WHEN COALESCE(fe.personal_fee_hist, 0) > 0 THEN fe.personal_fee_hist ELSE fe.group_fee END AS fee,
         d.pct, d.amt, d.n_base, d.n_period, d.future_fallback, d.pct_raw
    FROM pay
    JOIN lessons l ON l.pid = pay.id
    JOIN bounds  b ON b.pid = pay.id
    JOIN fee    fe ON fe.pid = pay.id
    JOIN disc    d ON d.pid = pay.id
),
calc AS (
  SELECT e.*,
         CASE WHEN e.pl = 0 OR e.bl = 0 THEN 0
              ELSE round(GREATEST(0,
                     e.fee * e.bl / e.pl * (1 - e.pct / 100)
                     - LEAST(e.amt, e.fee * (1 - e.pct / 100)) * e.bl / e.pl
                     - e.manual), 2) END AS due_exp,
         -- what the pre-fix code produced (amount only on full months, pauses count as full)
         CASE WHEN e.pl = 0 OR e.bl = 0 THEN 0
              ELSE round(GREATEST(0,
                     e.fee * e.bl / e.pl * (1 - e.pct / 100)
                     - CASE WHEN e.bl >= e.pl THEN e.amt ELSE 0 END
                     - e.manual), 2) END AS due_old_rule,
         -- fee implied by the stored amount (only when no amount discount is involved)
         CASE WHEN e.pl_stored > 0 AND e.bl_stored > 0 AND e.pct < 100 AND e.amt = 0 AND e.due > 0
              THEN round((e.due + e.manual) * e.pl_stored / e.bl_stored / (1 - e.pct / 100)) END AS implied_fee
    FROM exp e
),
labelled AS (
  SELECT c.*,
         c.due_exp - c.due AS diff,
         ARRAY_REMOVE(ARRAY[
           CASE WHEN c.is_registry THEN 'registry_not_audited' END,
           -- one-off SQL import: rows stamped exactly at midnight of the 1st
           CASE WHEN c.created_at = c.m::timestamp THEN 'imported_row' END,
           CASE WHEN c."groupId" IS NULL THEN 'payment_without_group' END,
           CASE WHEN c.n_windows > 0 AND c.n_overlap = 0 THEN 'orphan_no_enrollment_in_month' END,
           CASE WHEN NOT c.is_registry AND (c.pl <> c.pl_stored) THEN 'lessons_planned_mismatch' END,
           CASE WHEN NOT c.is_registry AND (c.bl <> c.bl_stored) THEN
                CASE WHEN c.in_free_window > 0 THEN 'lessons_billable_mismatch_free_window'
                     ELSE 'lessons_billable_mismatch' END END,
           CASE WHEN NOT c.is_registry AND abs(c.due_exp - c.due) >= 0.02 THEN
                CASE WHEN c.created_at = c.m::timestamp THEN 'amount_mismatch_imported_row'
                     WHEN c.status = 'paid' AND c.due = 0 AND c.paid = 0 AND c.due_exp > 0
                          THEN 'zero_row_stuck_paid'
                     WHEN COALESCE(c.personal_fee_hist, 0) > 0 THEN 'personal_fee_unverified'
                     -- student_group_fees is not readable: a stored amount that
                     -- implies one constant fee other than the group fee is
                     -- presumed to be a personal fee.
                     WHEN c.implied_fee IS NOT NULL AND abs(c.implied_fee - c.group_fee) >= 1
                          AND c.implied_fee IN (c.s_fee_copy) THEN 'personal_fee_presumed (students.monthlyFee)'
                     WHEN c.implied_fee IS NOT NULL AND abs(c.implied_fee - c.group_fee) >= 1
                          AND c.pl = c.pl_stored AND c.bl = c.bl_stored THEN 'fee_differs_from_group_fee'
                     WHEN abs(c.due_old_rule - c.due) < 0.02 AND c.amt > 0 AND c.bl < c.pl
                          THEN 'amount_discount_partial_month (fix pending deploy)'
                     WHEN c.future_fallback THEN 'discount_from_future_base_row'
                     WHEN c.pl = c.pl_stored AND c.bl = c.bl_stored AND (c.pct > 0 OR c.amt > 0)
                          THEN 'discount_mismatch'
                     WHEN c.pl = c.pl_stored AND c.bl = c.bl_stored THEN 'fee_mismatch'
                     ELSE 'amount_follows_lessons_mismatch' END END,
           CASE WHEN c.n_base > 0 AND c.n_period > 0 THEN 'overlap_base_and_period' END,
           CASE WHEN c.n_period > 1 THEN 'overlap_two_periods' END,
           CASE WHEN c.pct_raw > 100 THEN 'percent_over_100' END,
           CASE WHEN c.status <> CASE WHEN c.paid >= c.due THEN 'paid' WHEN c.paid > 0 THEN 'partial' ELSE 'unpaid' END
                THEN 'status_inconsistent' END,
           CASE WHEN c.due < 0 THEN 'amount_due_negative' END,
           CASE WHEN c.paid > c.due + 0.01 THEN 'paid_over_due' END
         ], NULL) AS cats
    FROM calc c
)
SELECT l.id AS "paymentId", l."studentId", l.org AS "organizationId", l."centerId", l."groupId",
       TO_CHAR(l.m, 'YYYY-MM') AS month, l.status, l.student_status,
       l.pl_stored || '/' || l.pl AS "planned stored/exp",
       l.bl_stored || '/' || l.bl AS "billable stored/exp",
       l.fee, l.pct, l.amt, l.manual,
       l.due AS "amountDue", l.due_exp AS "amountDueExpected", l.diff, l.paid AS "amountPaid",
       l.cats AS categories
  FROM labelled l
 WHERE cardinality(l.cats) > 0
 ORDER BY l.org, l."studentId", l.m, l."groupId";

-- Summary per category (replace the final SELECT above with this):
-- SELECT cat, COUNT(*) AS rows, ROUND(SUM(diff), 2) AS total_diff_uzs,
--        ROUND(SUM(ABS(diff)), 2) AS total_abs_diff_uzs
--   FROM labelled, unnest(cats) AS cat
--  GROUP BY cat ORDER BY rows DESC;
