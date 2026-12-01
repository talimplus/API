-- ============================================================================
-- Yo'qolgan to'lov qatorlari (DRY-RUN, faqat SELECT) — 2026-11-30
--
-- Bug: o'quvchi profilida `freeMonths` o'zgarganda oy vaqtincha to'liq tekin
-- bo'lib qolsa `recalcOpenPaymentRows` qatorni "dars yo'q" deb o'chirardi;
-- qaytarilganda `ensurePaymentsForStudents` faqat junction'dagi HOZIRGI
-- guruhlar uchun qayta yaratardi. Oy ichida ko'chirilgan/chiqqan guruhlar
-- qatori tiklanmasdi (student 666: 154 va 196 oktyabr).
--
-- Bu so'rov HECH NARSA YOZMAYDI. Natija — har bir (student, guruh, oy) uchun:
-- a'zolik oynasi oyga tegadi, taxminiy to'lanadigan darslar > 0, lekin
-- `payments` da qator yo'q.
--
-- Darslar soni TAXMINIY (SQL'da): jadval tarixi (`group_schedule_periods`),
-- guruh sanalari, a'zolik oynasi (joinedAt inclusive, leftAt exclusive),
-- `activatedAt`, pauza va bayram, HOZIRGI tekin oyna. Aniq summa uchun —
-- backend'dagi `computeMonthBilling` (tuzatilgan kod deploy qilingach
-- `node dist/src/scripts/payments-drift.js --verbose` "create" qatorlari).
--
-- Ishga tushirish: psql -f ... (yoki read-only MCP). Kerak bo'lsa pastdagi
-- `scope` CTE'sini o'zgartiring: hozir — freeMonths o'zgargan o'quvchilar.
-- ============================================================================

WITH scope AS (
  -- `freeMonths` o'zgargan o'quvchilar (student_events jurnali).
  SELECT ev."studentId",
         MIN(ev."occurredAt") AS "firstChangeAt",
         MAX(ev."occurredAt") AS "lastChangeAt",
         COUNT(*)              AS "changes"
    FROM student_events ev
   WHERE ev.type = 'profile_updated'
     AND ev.payload -> 'fields' ? 'freeMonths'
   GROUP BY ev."studentId"
),
enr AS (
  SELECT e."studentId", e."groupId", e."joinedAt", e."leftAt"
    FROM student_group_enrollments e
    JOIN scope s ON s."studentId" = e."studentId"
),
-- Hozirgi tekin oyna: barcha a'zoliklar bo'yicha
-- max(joinedAt, group.startDate, activatedAt) ning eng ertasi + N oy.
free AS (
  SELECT st.id AS "studentId",
         MIN(GREATEST(e."joinedAt",
                      COALESCE(g."startDate", e."joinedAt"),
                      (COALESCE(st."activatedAt", st."createdAt"))::date)) AS "freeFrom",
         st."freeMonths"
    FROM students st
    JOIN enr e ON e."studentId" = st.id
    JOIN groups g ON g.id = e."groupId"
   WHERE st."freeMonths" > 0
   GROUP BY st.id, st."freeMonths"
),
-- Har bir oyna × u tegadigan oylar.
enr_months AS (
  SELECT e.*, m::date AS "forMonth"
    FROM enr e
   CROSS JOIN LATERAL generate_series(
           date_trunc('month', e."joinedAt"),
           date_trunc('month', LEAST(COALESCE(e."leftAt" - 1, CURRENT_DATE), CURRENT_DATE)),
           interval '1 month') AS m
),
-- Oyning kunlari, oyna va guruh sanalari bilan kesishgani.
days AS (
  SELECT em."studentId", em."groupId", em."forMonth", d::date AS day
    FROM enr_months em
    JOIN groups g  ON g.id = em."groupId"
    JOIN students st ON st.id = em."studentId"
   CROSS JOIN LATERAL generate_series(
           GREATEST(em."forMonth", em."joinedAt", g."startDate",
                    (COALESCE(st."activatedAt", st."createdAt"))::date),
           LEAST((em."forMonth" + interval '1 month - 1 day')::date,
                 COALESCE(em."leftAt" - 1, DATE '9999-12-31'),
                 COALESCE(g."endDate", DATE '9999-12-31')),
           interval '1 day') AS d
),
lessons AS (
  SELECT dy.*
    FROM days dy
    JOIN groups g ON g.id = dy."groupId"
    JOIN centers c ON c.id = g."centerId"
   CROSS JOIN LATERAL (
     -- Shu kun uchun jadval: fromDate <= kun ga mos eng oxirgisi, yo'q bo'lsa eng birinchisi.
     SELECT p.days
       FROM group_schedule_periods p
      WHERE p."groupId" = dy."groupId"
      ORDER BY (p."fromDate" <= dy.day) DESC,
               CASE WHEN p."fromDate" <= dy.day THEN p."fromDate" END DESC NULLS LAST,
               p."fromDate" ASC
      LIMIT 1
   ) sp
   WHERE EXISTS (
           SELECT 1 FROM jsonb_array_elements(sp.days) x
            WHERE lower(x ->> 'day') = lower(trim(to_char(dy.day, 'FMDay'))))
     AND NOT EXISTS (SELECT 1 FROM group_pauses gp
                      WHERE gp."groupId" = dy."groupId"
                        AND dy.day BETWEEN gp."fromDate" AND gp."toDate")
     AND NOT EXISTS (SELECT 1 FROM holidays h
                      WHERE h."organizationId" = c."organizationId"
                        AND (h."centerId" IS NULL OR h."centerId" = c.id)
                        AND dy.day BETWEEN h."fromDate" AND h."toDate")
),
billable AS (
  SELECT l."studentId", l."groupId", l."forMonth",
         COUNT(*) AS "lessonsInWindow",
         COUNT(*) FILTER (
           WHERE f."freeFrom" IS NULL
              OR l.day <  f."freeFrom"
              OR l.day >= (f."freeFrom" + make_interval(months => f."freeMonths"))::date
         ) AS "billableNow"
    FROM lessons l
    LEFT JOIN free f ON f."studentId" = l."studentId"
   GROUP BY l."studentId", l."groupId", l."forMonth"
)
SELECT b."studentId",
       st."firstName" || ' ' || st."lastName" AS "student",
       st.status                              AS "studentStatus",
       st."freeMonths",
       c."organizationId",
       b."groupId",
       g.name                                 AS "groupName",
       TO_CHAR(b."forMonth", 'YYYY-MM')       AS "month",
       b."lessonsInWindow",
       b."billableNow"                        AS "billableLessonsEstimate",
       -- Shu oyda o'quvchining boshqa qatorlari (qachon yaratilgan — qayta yaratilganmi?)
       (SELECT json_agg(json_build_object('paymentId', p.id, 'groupId', p."groupId",
                                          'amountDue', p."amountDue", 'createdAt', p."createdAt")
                        ORDER BY p."groupId")
          FROM payments p
         WHERE p."studentId" = b."studentId" AND p."forMonth" = b."forMonth") AS "otherRowsThisMonth",
       (SELECT COUNT(*) FROM attendance a
         WHERE a."studentId" = b."studentId" AND a."groupId" = b."groupId"
           AND a.status IN ('present', 'late')
           AND date_trunc('month', a."lessonDate") = b."forMonth")              AS "presentMarks",
       sc."firstChangeAt"                     AS "freeMonthsFirstChangedAt",
       sc."lastChangeAt"                      AS "freeMonthsLastChangedAt",
       sc."changes"                           AS "freeMonthsChanges"
  FROM billable b
  JOIN scope sc   ON sc."studentId" = b."studentId"
  JOIN students st ON st.id = b."studentId"
  JOIN groups g   ON g.id = b."groupId"
  JOIN centers c  ON c.id = st."centerId"
 WHERE b."billableNow" > 0
   AND NOT EXISTS (SELECT 1 FROM payments p
                    WHERE p."studentId" = b."studentId"
                      AND p."groupId"   = b."groupId"
                      AND p."forMonth"  = b."forMonth")
 ORDER BY c."organizationId", b."studentId", b."forMonth", b."groupId";

-- ----------------------------------------------------------------------------
-- Qo'shimcha (faqat to'liq huquqli prod ulanishida — MCP'da audit_logs yopiq):
-- shu o'quvchilar bo'yicha chek qabul qilingan so'rovlar. O'chgan qatorning
-- cheklari CASCADE bilan yo'qolgan bo'lsa, izi faqat shu jurnalda qoladi.
--
-- SELECT l."createdAt", l."actorId", l.method, l.url, l.body, l."statusCode"
--   FROM audit_logs l
--  WHERE l.module = 'payments' AND l.success
--    AND l."createdAt" >= DATE '2026-10-01'
--    AND (l.url ~ '/(pay-partial|mark-as-paid|pay-debt)')
--    AND l.body::text ~ '"studentId":\s*(666|866)\b'   -- kerakli id'lar
--  ORDER BY l."createdAt";
-- ----------------------------------------------------------------------------

-- ============================================================================
-- 2-SO'ROV (DRY-RUN, faqat SELECT) — summadagi chegirma qisman oyda (2026-11-30)
--
-- Bug: `amount` (so'mda) chegirma faqat to'liq oyda (billable = planned)
-- qo'llanardi, qisman oyda butunlay tashlab ketilardi. Yangi formula:
--   amountDue = max(0, narx × (1 − foiz/100) − summa) × billable / planned − qo'lda chiqarilgan
--
-- Har bir qisman oy qatori (0 < billable < planned) uchun shu oy/guruhga
-- tegadigan summadagi chegirma topiladi:
--   - student_base_discounts: har doira (groupId NULL / shu guruh) o'z tarixidan —
--     fromMonth <= oy ga mos eng oxirgisi, bo'lmasa eng birinchisi; jadval bo'sh
--     bo'lsa students.discountPercent/discountAmount;
--   - student_discount_periods: fromMonth <= oy < toMonth (toMonth exclusive);
--   - guruhga bog'lanmagan summa faqat "asosiy" guruh qatorida
--     (butun oyni qamragan a'zolik, keyin eng erta joinedAt, keyin kichik groupId).
-- Narx×(1−foiz) joriy qatordan teskari chiqariladi:
--   (amountDue + qo'lda) × planned / billable  (so'mgacha yaxlitlanadi)
-- — eski formula qisman oyda summani umuman ayirmagani uchun bu aniq.
--
-- `correctDue` NULL bo'ladi: joriy qarz 0 (teskari chiqarib bo'lmaydi) yoki
-- reestr qatori (qarz faqat o'z darslaridan). `hasPause = true` qatorlarda eski
-- kod summani TO'LIQ ayirgan bo'lishi mumkin (pauza "to'liq oy" hisoblanardi) —
-- ular qo'lda tekshiriladi. Aniq natija: deploydan keyin
-- `node dist/src/scripts/payments-drift.js --verbose` (ochiq qatorlar).
-- `status = paid` qatorlar odatiy qayta hisoblashda TEGILMAYDI — farq ular uchun
-- ortiqcha to'langan pul (`overpaidIfRepriced`), qaror admin'da.
-- ============================================================================

WITH pay AS (
  SELECT p.id, p."studentId", p."groupId", p."forMonth",
         p."amountDue"::numeric AS due, p."amountPaid"::numeric AS paid,
         p."manualExcludedAmount"::numeric AS manual,
         p."lessonsPlanned" AS pl, p."lessonsBillable" AS bl, p.status, p."isRegistry"
    FROM payments p
   WHERE p."lessonsPlanned" > 0
     AND p."lessonsBillable" > 0
     AND p."lessonsBillable" < p."lessonsPlanned"
),
base_scope AS (
  SELECT DISTINCT ON (pay.id, d."groupId")
         pay.id AS pid, d."groupId", d.percent::numeric AS pct, d.amount::numeric AS amt
    FROM pay
    JOIN student_base_discounts d
      ON d."studentId" = pay."studentId"
     AND (d."groupId" IS NULL OR d."groupId" = pay."groupId")
   ORDER BY pay.id, d."groupId",
            (d."fromMonth" <= pay."forMonth") DESC,
            CASE WHEN d."fromMonth" <= pay."forMonth" THEN d."fromMonth" END DESC NULLS LAST,
            d."fromMonth" ASC
),
base_fallback AS (
  SELECT pay.id AS pid, NULL::int AS "groupId",
         s."discountPercent"::numeric AS pct, s."discountAmount"::numeric AS amt
    FROM pay
    JOIN students s ON s.id = pay."studentId"
   WHERE NOT EXISTS (SELECT 1 FROM student_base_discounts d WHERE d."studentId" = pay."studentId")
),
periods AS (
  SELECT pay.id AS pid, d."groupId", d.percent::numeric AS pct, d.amount::numeric AS amt
    FROM pay
    JOIN student_discount_periods d
      ON d."studentId" = pay."studentId"
     AND (d."groupId" IS NULL OR d."groupId" = pay."groupId")
     AND d."fromMonth" <= pay."forMonth"
     AND (d."toMonth" IS NULL OR d."toMonth" > pay."forMonth")
),
alld AS (
  SELECT * FROM base_scope UNION ALL SELECT * FROM base_fallback UNION ALL SELECT * FROM periods
),
prim AS (
  SELECT pay.id AS pid, (
    SELECT e."groupId"
      FROM student_group_enrollments e
     WHERE e."studentId" = pay."studentId"
       AND e."joinedAt" <= (pay."forMonth" + interval '1 month - 1 day')::date
       AND (e."leftAt" IS NULL OR e."leftAt" > pay."forMonth")
     ORDER BY (e."joinedAt" <= pay."forMonth"
               AND (e."leftAt" IS NULL OR e."leftAt" > (pay."forMonth" + interval '1 month - 1 day')::date)) DESC,
              e."joinedAt", e."groupId"
     LIMIT 1) AS g
    FROM pay
),
agg AS (
  SELECT a.pid,
         LEAST(100, SUM(a.pct)) AS pct,
         SUM(CASE WHEN a."groupId" IS NOT NULL OR pr.g IS NULL OR pr.g = pay."groupId"
                  THEN a.amt ELSE 0 END) AS amt
    FROM alld a
    JOIN pay  ON pay.id = a.pid
    JOIN prim pr ON pr.pid = a.pid
   GROUP BY a.pid
),
calc AS (
  SELECT pay.*, agg.pct, agg.amt,
         CASE WHEN pay.due > 0 AND NOT pay."isRegistry"
              THEN round(GREATEST(0,
                     GREATEST(0, round((pay.due + pay.manual) * pay.pl / pay.bl) - agg.amt)
                       * pay.bl / pay.pl - pay.manual), 2)
         END AS "correctDue"
    FROM agg JOIN pay ON pay.id = agg.pid
   WHERE agg.amt > 0
)
SELECT c."studentId",
       st."firstName" || ' ' || st."lastName"  AS student,
       ce."organizationId",
       c."groupId",
       TO_CHAR(c."forMonth", 'YYYY-MM')        AS month,
       c.id                                    AS "paymentId",
       c.status,
       c.bl || '/' || c.pl                     AS lessons,
       c.pct                                   AS "discountPercent",
       c.amt                                   AS "discountAmountMonthly",
       c.due                                   AS "currentDue",
       c."correctDue",
       c."correctDue" - c.due                  AS "diff",
       c.paid                                  AS "amountPaid",
       CASE WHEN c."correctDue" IS NOT NULL AND c.paid > c."correctDue"
            THEN c.paid - c."correctDue" END   AS "overpaidIfRepriced",
       EXISTS (SELECT 1 FROM group_pauses gp
                WHERE gp."groupId" = c."groupId"
                  AND gp."fromDate" < c."forMonth" + interval '1 month'
                  AND gp."toDate" >= c."forMonth") AS "hasPause",
       c."isRegistry"
  FROM calc c
  JOIN students st ON st.id = c."studentId"
  JOIN centers ce  ON ce.id = st."centerId"
 ORDER BY ce."organizationId", c."studentId", c."forMonth", c."groupId";
