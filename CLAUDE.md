# Backend — `learning-center-saas`

Ta'lim markazlari uchun multi-tenant CRM backendi. NestJS 10 + TypeORM 0.3 + Postgres.
Bu fayl loyihani qaytadan o'qib chiqmaslik uchun: modul xaritasi, domen qoidalari
va konvensiyalar shu yerda.

> Frontend — `../cabinet_front_new/` (faol; qoidalari `.claude/rules/*.md` da).
> `../cabinet_front/` — eski versiya, faqat o'qish/namuna uchun. API kontrakti
> o'zgarsa ikkalasi **bir vaqtda** to'g'rilanadi.

---

## 1. Ishga tushirish

```bash
npm run start:dev      # watch (nest start --watch)
npm run build          # nest build -> dist/
npm run lint           # eslint --fix
npm test               # ⚠️ hozir ishlamaydi (pastda "Ma'lum muammolar")
npm run migration:run      # build + typeorm migration:run
npm run migration:revert
npm run migration:generate -- db/migrations/<Name>
```

- Port: `PORT` (default **3004**), Swagger: `http://localhost:3004/api`
- Env: `.env` (`DB_HOST/DB_PORT/DB_USER/DB_PASS/DB_NAME`, `PORT`, JWT, OpenAI).
  `TRUST_PROXY=true` — server nginx/traefik ortida turganda (xodim davomatida
  mijoz IP'sini to'g'ri aniqlash uchun; batafsil 6.8).
  ⚠️ Telegram bot tokeni env'da **emas** — har bir tashkilot o'z botini
  kabinetdan ulaydi (`telegram_bot_settings.botToken`, batafsil 6.10).
- Import alias: `@/` → `src/`. `db/` papkasi alias'siz (`db/data-source`).
- `dist/` kompilyatsiya natijasi: `dist/src/...` va `dist/db/...`.

## 2. So'rov yo'li (global konfiguratsiya)

`main.ts`: `CustomValidationPipe` (global) + `TypeOrmExceptionFilter` (global) + CORS
(`Content-Disposition` ochilgan — Excel eksporti uchun) + Swagger `/api` (bearer auth)
+ body limiti **2mb** (standart 100kb yetmasdi: tashkilot logotipi data URL bo'lib keladi).

Global guard'lar (`app.module.ts`, shu tartibda):

| Guard | Vazifasi |
|---|---|
| `JwtAuthGuard` | JWT tekshiradi, `@Public()` bo'lmasa majburiy. `req.user` to'ldiradi |
| `AccessGuard` | Organization obunasi faolmi (`isVip` yoki active subscription) |
| `RolesGuard` | Eski `@Roles(...)` (yangi kodda **ishlatilmaydi**) |
| `PermissionsGuard` | `@RequirePermissions('x.y')` — dinamik ruxsatlar |

`req.user` ichida: `userId`, `role`, `centerId`, `organizationId`, `permissions`.

**Xatolik formati:**
- 422 — `ValidationException` → `{ statusCode, message: 'Validation Failed', errors: { field: msg } }`.
  Global pipe `class-validator` xatolarini shu shaklga keltiradi (`whitelist`, `forbidNonWhitelisted`).
- Postgres `23505` (unique) → `TypeOrmExceptionFilter` uni maydonga bog'langan 422 ga aylantiradi.
- 400 — umumiy biznes qoidasi (`BadRequestException`), frontda snackbar'da chiqadi.

## 3. Multi-tenancy

```
Organization ─┬─ Subscription (obuna, AccessGuard tekshiradi)
              └─ Center (filial) ─┬─ User (xodim/o'qituvchi)
                                  ├─ Room, Subject, Syllabus
                                  ├─ Group ─ GroupSchedule
                                  └─ Student ─ Payment
```

**Qoida:** har bir so'rov `organizationId` bilan chegaralanadi (IDOR oldini olish).
Admin/super_admin `centerId` ni tanlashi mumkin, qolganlar o'z `req.user.centerId` ida qamalgan.
Yangi servis metodi yozayotganda `organizationId` parametri **majburiy**.

## 4. Ruxsatlar (dinamik rollar)

- Katalog: `src/common/permissions/permission.catalog.ts` — **yagona manba** (~76 ta kalit,
  `<modul>.<amal>` ko'rinishida, UI uchun uz/ru label bilan, guruhlarga bo'lingan).
  `GET /roles/permissions` shu ro'yxatni frontga beradi.
- Boshlang'ich rollar: `src/common/permissions/role.presets.ts` (manager/reception/teacher/other + qulflangan `admin` va `student`).
  Ro'yxatdan o'tishda seed qilinadi.
- `admin` roli — `permissions = ['*']`, `isLocked`, o'zgartirib bo'lmaydi.
- Endpoint himoyasi: `@RequirePermissions('students.create')`. Bir nechta kalit — **OR**.
- `users.role` (enum) saqlangan, lekin u endi faqat **rol turi** (masalan `teacher`
  guruhga biriktiriladi va foiz oladi). Ruxsat `users.userRole.permissions` dan o'qiladi.
- `RolesService` da 15 soniyalik kesh + invalidatsiya → admin rolni o'zgartirsa,
  xodim qayta login qilmasdan yangi ruxsatni oladi.
- **Yangi `@RequirePermissions` qo'shilsa/o'zgarsa** → frontda `npm run gen:api-permissions`.

## 5. Modullar

| Modul | Route | Nima qiladi |
|---|---|---|
| `auth` | `/auth` | login/register, JWT, `jwt.strategy.ts` |
| `blacklist` | — | logout qilingan tokenlar, kunlik tozalash cron'i (03:00) |
| `organizations` | `/organizations` | tenant, obuna holati |
| `subscriptions` | `/subscriptions` | obuna/tarif |
| `centers` | `/centers` | filiallar (`/centers/all` — ochiq) |
| `users` | `/users` | xodimlar, `/users/me`, maosh/foiz sozlamalari, **bloklash** (`PUT /users/:id/active`), **ishdan bo'shatish/arxiv** (6.5.2) |
| `roles` | `/roles` | dinamik rollar, `/roles/permissions` |
| `rooms`, `subjects` | `/rooms`, `/subjects` | ma'lumotnomalar |
| `groups` | `/groups`, `/group` | guruh CRUD, status, **narx tarixi** (`group-fee.service.ts`), `groups-lifecycle.service.ts` (kunlik 03:00 auto-finish) |
| `group_schedule` | `/group-schedule` | guruh dars kunlari/vaqti, **dars jadvali** (`/board`) va xona/o'qituvchi bandligi (`/conflicts`) |
| `attendance` | `/groups/:groupId/attendance` | o'quvchilar davomati + dars ko'chirish (`AttendanceLessonOverride`) |
| `staff-attendance` | `/staff-attendance` | **xodim davomati** ("Keldim", kechikish, ishonchlilik, hisobot) |
| `students` | `/students`, `/student` | o'quvchi CRUD, status, chegirma davrlari, **boshqa guruhga ko'chirish** |
| `enrollments` | — | a'zolik oynalari (`joinedAt`/`leftAt`) — billing chegaralari uchun yagona manba |
| `leads` | `/leads` | potentsial mijoz, `transferToStudent` |
| `candidates` | `/candidates` | **ishga nomzodlar (HR)**: ish so'rab kelgan/topilgan odamlar bazasi (filialga bog'langan, telefon unique emas). **Lavozim** (`position`: teacher/assistant/admin/manager/sales/marketing/accountant/other; fan faqat teacher — majburiy — va assistant'da, boshqasida tozalanadi), **holat** (`status`: new/hired/maybe/rejected, `PUT /candidates/:id/status`), **xodimlarga o'tkazish** (`POST /candidates/:id/hire` — `users.create` ham kerak; `UsersService.create` + `hiredUserId`, ikki marta emas, o'tkazilgandan keyin holat o'zgarmaydi). Ruxsat: `candidates.view` / `candidates.manage` |
| `payments` | `/payments` | **eng katta modul** — oylik hisob, cheklar, eksport |
| `teacher-earnings` | `/teacher-earnings` | o'qituvchi oylik daromadi + carryover |
| `staff-salaries` | `/staff-salaries`, `/staff` | xodim maoshlari, to'lovlari, **jarimalar** va xodim sahifasi (overview) |
| `expenses` | `/expenses` | xarajatlar |
| `referrals` | `/referrals` | do'st taklif qilish chegirmasi |
| `syllabus` | `/syllabuses`, `/groups/:id/plan`, `/teachers/me` | kurs rejasi, AI yordamchi (OpenAI), o'qituvchining bugungi darslari |
| `telegram` | `/telegram` | **ota-onalar boti** — QR ulanish, to'lov/davomat/qarz xabarlari |
| `statistics` | `/statistics/dashboard`, `/statistics/overview`, `/statistics/trend`, `/statistics/details/:kind`, `/teachers/me/dashboard` | dashboard ko'rsatkichlari. **Kun oralig'idagi statistika** (2026-11-16, `StatisticsOverviewService` + `StatisticsDetailsService`, `statistics-range.util.ts`): `fromDate/toDate` (YYYY-MM-DD, inclusive, default joriy oy). **Kirim — to'lov oyiga** (2026-11-29, `INCOME_DAY`): chek o'z oyi ichida tushgan bo'lsa — `COALESCE(paidAt, receivedAt, createdAt)` kuni, boshqa oyda (kech/oldindan) — o'sha oyning 1-sanasi; `income.otherMonthAmount/Count`, details'da `otherMonth` va `summary.byReceivedMonth` (qaysi oyda qancha tushgan), trend ham shunday (ko'chirilgan chek emas). Qolgan kassa — pul harakatlangan kun: `refundedAt`, xarajat (`forMonth` oyi ichida kiritilgan bo'lsa — `createdAt` kuni, aks holda oyning 1-sanasi), `staff_salary_payments.paidAt` + avans `createdAt`; `balance = kirim − qaytarilgan − xarajat − oylik`. O'quvchi to'lovlari/qarz — oraliq **tegadigan oylar** bo'yicha. `details/{income,expenses,salaries,students,debts}` — blok ortidagi qatorlar (`summary` blok raqamiga teng). `trend?months=6|12` — sahifa davriga bog'liq emas. Eski `/statistics/dashboard` (oy bo'yicha) eski front uchun saqlangan; **o'qituvchi dashboardi** (`TeacherDashboardService`, `teacher.dashboard`): o'z guruhlari bo'yicha oy to'lovlari, qarz, davomat, 6 oylik trend, qarzdorlar; `groups[].students` — guruhning shu oydagi BARCHA o'quvchilari (a'zolik oynasi / shu oy qatori / eski qarz) holati va summalari bilan. O'qituvchi doim o'zini ko'radi, boshqa rol `teacherId` bilan |
| `audit-logs` | `/audit-logs` | **harakatlar jurnali** — global interceptor, har bir o'zgartiruvchi so'rov (6.12) |
| `registry` | `/registry` | **davlat reestri** — filial sozlamasi, davlat puli, oyma-oy hisob (6.13). Tarix — alohida `RegistryPeriodsModule` (billing ham shuni o'qiydi) |
| `student-history` | `/students/:id/timeline` | **o'quvchi tarixi** (timeline) + `student_events` jurnali (6.5.3) |
| `lessons` | — | **bo'sh stub modul** (entity bor, logika yo'q) |

## 6. Domen qoidalari

### 6.1 Guruh (`groups`)

- `startDate` / `endDate` (DATE, guruh timezone'ida, **inclusive**) — darslar, to'lovlar,
  syllabus rejasi va avtomatik yopilish shu sanalarga qarab ishlaydi. `endDate = null` → muddatsiz.
  `startDate` o'tgan sana bo'lishi mumkin — orqaga sanalash 6.1.3 da.
- Status: `new → started → finished`. `changeStatus` da `endDate` majburiy mos keladi;
  `finished` qilinganda kelajakdagi `endDate` bugunga tortiladi.
- **`started` qilish uchun `endDate` ham, `room` ham bo'lishi shart.** Yetishmaganlari
  bitta 422 da qaytadi (`endDate`, `roomId`) — front tahrirlash formasini ochib xatoni
  aynan shu maydonlarga qo'yadi.
- **Xona guruhning o'z filialidan bo'lishi shart** (`create` ham, `update` ham
  tekshiradi; o'qituvchi ham shunday). Xona o'chirilsa guruh **o'chmaydi** —
  FK `ON DELETE SET NULL`, guruh "xonasiz" bo'lib qoladi.
- Kunlik cron (03:00) `endDate` o'tgan guruhlarni yopadi va o'quvchilar statusini moslaydi
  (`syncStudentStatusesForGroups`: hamma guruhi tugagan o'quvchi → `finished`).
- Sana/jadval o'zgarsa → shu guruhning **ochiq** to'lovlari qayta hisoblanadi.
  Tugash sanasi **oldinga tortilsa** (yoki `finished` qilinsa) to'liq to'langan
  oylar ham qayta hisoblanadi — o'tmagan darslar puli `creditAmount` ga (boshqa qarzlarga o'tadi).
- `lessonDurationMinutes` (default 90) — bitta darsning uzunligi. Guruhning
  barcha darslari bir xil uzunlikda deb hisoblanadi.
- **O'chirish:** faqat o'z tashkiloti/filiali ichida; to'lov yoki davomat tarixi
  bor guruh o'chirilmaydi (400) — `finished` qilinadi.
- **O'qituvchi** faqat `teacher` turidagi xodim bo'ladi (422 `teacherId`).

### 6.1.3 O'tgan sana bilan boshlash / qo'shish (orqaga sanalash, 2026-10-30)

Guruh sistemaga kech kiritilsa ("darslar 5 kun oldin boshlangan"). Pul **statusga
emas, sanalarga** qaraydi: `billable = [group.startDate..endDate] ∩ a'zolik oynasi
∩ activatedAt dan`. Shuning uchun faqat `startDate` ni surish yetmaydi — guruh
sistemada bo'lmagan paytda qo'shilgan o'quvchilarning `joinedAt` (va `activatedAt`)
i ham suriladi.

| Qayerda | Nima |
|---|---|
| `PUT /groups/change-status/:id` `{status:'started', startDate?, backdateStudentIds?}` | darslar boshlangan sana (≤ bugun); ids berilmasa — barcha nomzodlar |
| `PUT /groups/:id` `{startDate, backdateStudentIds?}` | tahrir; ids berilmasa — **hech kim** |
| `POST /groups/:id/start-date/preview` | ta'sir (hech narsa yozmaydi): `candidates`, `rows`, `totals`, `paidSalaryMonths`, `attendanceBefore` |
| `PUT /students/change-status/:id?status=ACTIVE` `{startDate?}` | faqat BIRINCHI faollashtirish: `activatedAt` = sana, ochiq oynalar `max(sana, group.startDate)` ga |
| `PUT /students/:id` `{groupIds, groupJoinedAt?}` | tahrirda YANGI qo'shilgan guruhlar uchun qo'shilgan sana (guruh boshlanishidan oldin emas) |
| `POST /students/:id/start-date/preview` `{startDate, groupIds?}` | o'quvchi uchun preview |

- Servislar: `GroupStartDateService` (groups), `StudentStartDateService` (students),
  `PaymentsService.previewBackdating` / `rebillAfterBackdating`.
- **Nomzod** (suriladigan o'quvchi): ochiq oynasi yangi sanadan keyin, guruhda
  yagona oynasi bor va **ko'chirilmagan** (`transferredFromGroupId IS NULL`) —
  ko'chirilganni surish eski guruh bilan bir darsga ikki marta pul olardi.
- Preview — sof hisob: `computeMonthBilling({ windowsOverride })` + o'zgartirilgan
  student/group nusxalari; boshida va oxirida billing keshlari tozalanadi.
- Qo'llash: yetishmagan oylar `ensurePaymentsForStudent({ groupIds })` bilan
  (boshqa guruhlarga tegmaydi), keyin `[eng erta oy .. ta'sirlangan oxirgi oy]`
  qatorlari **force** bilan qayta hisoblanadi (PAID ham: dars kamaysa —
  `creditAmount`, ko'paysa — qarz). Oyligi berilgan oy muzlagan qoladi.
- Cheklar: sana bugundan keyin emas, 24 oydan uzoq emas, `endDate` dan keyin emas;
  yangi sanadan oldingi kunlarga davomat bo'lsa — 422 `startDate`.
- **Tashkilot ochilgan kundan oldin bo'lolmaydi** (`organizations.createdAt`,
  `organization-opened.util.ts`): guruh yaratish/boshlash/tahrir (`startDate`),
  faollashtirish (`startDate`), yangi guruhga qo'shish (`groupJoinedAt`) — 422.
  `GET /organizations/branding` → `openedOn` (front kalendarda `minDate`).
  Undan oldingi oylar faqat bir martalik SQL import bilan.
- Front: `GroupStartDialog` / `StudentStartDialog` + umumiy `BackdateImpact`
  (ogohlantirish oynasi, Confirm faqat preview'dan keyin).
- Ssenariy testi (nusxa bazada, 24 tekshiruv): guruhni 05-okt dan boshlash,
  NEW o'quvchini 12-okt dan faollashtirish, tahrirda yangi guruhga 15-okt dan
  qo'shish (guruh boshlanishidan oldingi sana — 422), sanani keyinga surish
  (davomat — 422; to'langan oy — refund), ko'chirilgan o'quvchi nomzod emas.

### 6.1.2 Jadval, o'qituvchi tarixi va pauza (MUHIM, 2026-09-27)

Uchalasi ham "o'tgan darslar o'tgan holicha qoladi" tamoyili bo'yicha:

| Jadval | Ma'no | Kim o'qiydi |
|---|---|---|
| `group_schedule_periods` (`groupId, fromDate, days jsonb`) | sana uchun jadval = `fromDate <= sana` ga mos eng oxirgisi, yo'q bo'lsa eng birinchisi | `computeLessonDates({ schedulePeriods })`: to'lov, jurnal, davomat tekshiruvi, kechikish, syllabus, komissiya |
| `group_teacher_periods` (`groupId, teacherId, fromDate`) | sana uchun o'qituvchi (xuddi shu qoida) | `TeacherEarningsService.computeCommissionAmount` |
| `group_pauses` (`fromDate..toDate` inclusive, `reason`) | bu kunlarda dars **o'tkazilmaydi** | `computeLessonDates({ pauses })` + to'lovda `lessonsBillable` dan chiqariladi |

- `group_schedule` — faqat HOZIRGI jadval (dars jadvali sahifasi, bandlik). Jadval
  `PUT /groups/:id` da **haqiqatan o'zgarganda** (kun+vaqt kaliti solishtiriladi —
  forma har saqlashda `days` yuboradi) yangi davr `scheduleEffectiveFrom` (default
  bugun) dan yoziladi, undan keyingi davrlar o'chadi. O'tgan oylar proratsiyasi va
  eski kunlardagi davomat saqlanadi. Tarix yuklanmagan joyda (`schedulePeriods`
  undefined) eski xatti-harakat — `group_schedule`.
- Yuklash: `ensureSchedulePeriods` / `ensureGroupPauses`
  (`group_schedule/schedule-periods.util.ts`) — guruh obyektiga bir marta yuklaydi.
- O'qituvchi almashsa (`teacherEffectiveFrom`, default bugun) — tarixga yoziladi va
  o'sha oydan joriy oygacha ikkala o'qituvchining komissiyasi qayta hisoblanadi.
  Oy o'rtasida almashgan guruhda har bir to'lov o'quvchining shu oydagi darslari
  (a'zolik oynasi bilan) soniga qarab bo'linadi. Oylik berilgan (muzlatilgan) oy
  eski o'qituvchidan qaytarib olinmaydi — faqat yangisiga carryover.
  `teacherEffectiveFrom` **kelajakda bo'lolmaydi** va almashtirilayotgan
  o'qituvchining oyligi berilgan oyga tusha olmaydi (422 `teacherEffectiveFrom`)
  — aks holda bitta dars uchun ikki marta to'lanardi. Orqaga sanalanib butun oy
  yangisiga o'tsa, eski o'qituvchi yangi tarixda ko'rinmaydi — shuning uchun
  `teachersReplacedFrom` yozishdan oldin uni topadi va daromadi alohida qayta
  hisoblanadi (`recalcTeacherEarningsForGroupMonth(..., extraTeacherIds)`).
- **Guruh tarixi** — `GET /groups/:id/timeline` (`groups.view`,
  `GroupTimelineService`): yuqoridagi tarix jadvallari + narx, ko'chirilgan
  darslar va a'zolik oynalaridan yig'iladi (alohida audit jadvali yo'q). Status
  va xona tarixi saqlanmaydi; kim o'zgartirgani faqat pauza/dars ko'chirishda bor.
- **Bayram kunlari** (`holidays`, `HolidaysModule`, `GET/POST/PUT/DELETE /holidays`):
  butun tashkilot (`centerId = null`) yoki bitta filial. Bu kunlarda hech bir
  guruhda dars yo'q (jurnal, davomat, kechikish, syllabus). To'lovda bayram
  darslari **rejadan ham** chiqariladi — oylik narx **o'zgarmaydi** (pauzadan
  farqi shu). `ensureGroupHolidays` guruhga yuklaydi; lesson-dates javobida
  `holidays` (oraliqdagi). Ruxsat: ko'rish `schedule.view|groups.view|attendance.view`,
  boshqarish `schedule.manage`. Davomat yozilgan kun — 422 (tahrirlashda faqat
  yangi qo'shilgan kunlar tekshiriladi; faqat nom o'zgarsa qayta hisob yo'q).
- Pauza: `GET/POST/DELETE /groups/:id/pauses` (`groups.view` / `groups.update`),
  `GroupPausesService`. Sabab majburiy, davrlar kesishmaydi, davomat yozilgan kunni
  to'xtatib bo'lmaydi (422). Qo'shilganda/o'chirilganda guruh to'lovlari (PAID ham)
  qayta hisoblanadi. `lessonsPlanned` o'zgarmaydi — oylik narx to'xtatilgan
  darslar ulushiga kamayadi.

### 6.1.1 Dars jadvali va bandlik (`group_schedule`)

`ScheduleBoardService` (`group_schedule/schedule-board.service.ts`) — alohida
kichik modul (`ScheduleBoardModule`), uni ham `GroupsModule`, ham
`GroupScheduleModule` ishlatadi (`GroupFeeModule` bilan bir xil sabab).

- **To'qnashuv qoidasi:** bir kunda, bir xonada (yoki bir o'qituvchida) vaqti
  kesishgan ikkita dars bo'lolmaydi. Oraliq yopiq-ochiq:
  `[startTime .. startTime + lessonDurationMinutes)` — ya'ni 09:00–10:30 va
  10:30–12:00 **to'qnashmaydi**, 09:00–10:30 va 10:00–11:30 to'qnashadi.
- Tekshiruv guruh yaratishda ham, tahrirlashda ham bajariladi
  (`assertScheduleAvailable`) va **422** bo'lib qaytadi: xona to'qnashuvi
  `roomId` maydoniga, o'qituvchiniki `teacherId` ga bog'lanadi.
  **Bandlik — ogohlantirish, to'siq emas** (2026-10-26): body'da
  `allowScheduleConflicts: true` bo'lsa to'qnashuv bloklamaydi, faqat
  `logger.warn` ga yoziladi. Front ogohlantirishda "baribir saqlash" belgisi
  qo'yilgandagina yuboradi. Sabab: ikki o'qituvchi guruhlarini almashtirganda
  birinchi saqlash doim to'qnashadi (ikkinchisi hali o'z guruhida).
- `POST /group-schedule/conflicts` — saqlashdan oldin tekshirish (forma
  natijani input ostida ko'rsatadi). Ruxsat: `schedule.view` **yoki**
  `groups.create` **yoki** `groups.update`.
- `GET /group-schedule/board?centerId=` — sahifa uchun **butun hafta**:
  filial xonalari + tugamagan guruhlarning barcha darslari. Kunni front
  o'zi filtrlaydi. O'qituvchi ham butun jadvalni ko'radi (xona bandligi —
  umumiy ma'lumot). Ruxsat: `schedule.view`.

### 6.2 Guruh narxi — oyga bog'langan (MUHIM)

Narx `groups.monthlyFee` da emas, **`group_fee_periods`** jadvalida (oy aniqligida):

| Ustun | Ma'no |
|---|---|
| `groupId` + `fromMonth` | unique; `fromMonth` — narx kuchga kirgan oy (YYYY-MM-01) |
| `monthlyFee` | shu oydan boshlab amal qiladigan to'liq oylik narx |

- Oy uchun narx = `fromMonth <= forMonth` shartiga mos **eng oxirgi** qator;
  mos qator bo'lmasa — **eng birinchi** qator; umuman bo'lmasa — `groups.monthlyFee`
  (`pickFeeForMonth`, `group-fee.service.ts`).
- `groups.monthlyFee` — faqat **joriy oyda amal qilayotgan** narxning denormalizatsiya
  qilingan nusxasi (ro'yxat/eksport uchun). Uni kunlik cron (00:05) va har o'qishda
  `attachFeeInfo` yangilaydi. **Pulni undan hisoblash mumkin emas.**
- **Biznes qoida:** narx oyning istalgan kunida o'zgartirilsa ham **keyingi oydan**
  kuchga kiradi. Joriy va o'tgan oylar (to'langan ham, to'lanmagan ham) tegilmaydi.
- Xatoni tuzatish: `PUT /groups/:id` ga `applyFeeFrom: 'current_month'` →
  shu oydan qo'llanadi va joriy oyning **ochiq** to'lovlari qayta hisoblanadi.
- Yangi narx joriy narx bilan teng bo'lsa — rejalashtirilgan kelgusi o'zgarish bekor bo'ladi.
- Javobda: `monthlyFee` (joriy oy), `upcomingMonthlyFee` + `upcomingFeeFromMonth` (reja yoki null).
- **O'quvchining shaxsiy narxi ustun** (shu guruhda): `student_group_fees` da shu
  guruh uchun narx > 0 bo'lsa, guruh narxi o'zgarishi bu o'quvchiga shu guruhda ta'sir qilmaydi.

### 6.3 To'lovlar (`payments`) — hisob mantiqi

Bitta qator = `(studentId, groupId, forMonth)` unique. Oy — `YYYY-MM-01` (DATE).

```
baseMonthlyFee = <shu OY, shu GURUH shaxsiy narxi> > 0 ? o'sha
                                                      : <shu OY uchun guruh narxi>
amountDue = max(0, baseMonthlyFee * (1 - discountPercent / 100) - discountAmount)
          * (lessonsBillable / lessonsPlanned)   // proratsiya (summa chegirma ham)
          - manualExcludedAmount                 // reception qo'lda chiqargan summa
          // yagona manba: payments/amount-due.util.ts
```

- `lessonsPlanned` — **to'liq kalendar oy** jadvali bo'yicha darslar soni
  (guruh sana chegarasidan qat'i nazar).
- `lessonsBillable` — shundan o'quvchi to'laydiganlari: `[group.startDate..endDate]` ∩
  o'quvchining faol oynasi (`activatedAt`/guruhga qo'shilgan sana … `stoppedAt` /
  `plannedStudyUntilDate`). Oy o'rtasida qo'shilish/ketish shu yerda proratsiya bo'ladi.
- `lessonsExcused` (sababli) — **to'lovni kamaytirmaydi**, faqat ma'lumot (Req1).
  Kamaytirish faqat qo'lda: `manualExcludedAmount` (+ sabab majburiy).
- Chegirma — `student_discount_periods` (oy oralig'i, `toMonth` EXCLUSIVE, 100% cap) +
  doimiy `student_base_discounts`. Bir guruh uchun davrlar ustma-ust tushsa 422
  ("barcha guruhlar" davri har bir guruh davri bilan kesishadi). Formada "Davrlar
  bo'yicha" yoqilsa doimiy chegirma olib tashlanadi (odatiy oy qoidasi bilan).
  Eski `students.discountPercent + discountAmount` ham XOR (2026-12-01, audit:
  `docs/billing-spec.md`).
- **Tugatildi (`finished`)** — `stopped` kabi: so'ralgan sana (default bugun) da barcha
  a'zolik oynalari yopiladi va hisob shu kundan to'xtaydi; shu sanadan keyin
  qatnashgan darsi bo'lsa — oxirgi qatnashgan darsdan keyingi kundan.
- **Har qanday qayta hisob** (tungi sync, guruh, o'quvchi) 0/0 "paid" qatorni ham
  yangilaydi, va dars qolmagan qatorni a'zolik oynasi bor va guruh o'sha oyda
  ishlayotgan bo'lsa o'chirmaydi (0 da qoldiradi). Tuzatish skripti:
  `src/scripts/payments-repair.ts` (dry-run / `--apply`).
- **Doimiy chegirma oyga bog'langan** (`student_base_discounts`, `StudentBaseDiscountService`,
  guruh narxi davrlari bilan bir xil uslub). `PUT /students/:id` da qiymat o'zgarsa:
  shu oy uchun o'quvchidan pul olinmagan bo'lsa (`amountPaid = 0` va `pending` chek
  yo'q, istalgan guruhda) — **shu oydan**, olingan bo'lsa — **keyingi oydan** kuchga
  kiradi. O'tgan oylar hech qachon qayta narxlanmaydi (davomat o'zgarishida ham).
  Oy uchun qiymat = `fromMonth <= forMonth` ga mos eng oxirgi qator, bo'lmasa eng
  birinchisi, jadval bo'sh bo'lsa — `students` ustunlari. `students.discountPercent/Amount`
  — admin oxirgi kiritgan qiymat (forma/ro'yxat uchun), pul undan emas, tarixdan.
  Birinchi o'zgarishda eski qiymat `from − 1 oy` qatori sifatida yoziladi.
  Davr **foizda** (`percent`) yoki **summada** (`amount`, so'm/oy) — aynan bittasi
  (aks holda 422). `groupId` bo'lsa faqat o'sha guruh to'loviga (ikki fanda
  o'qiganga chegirma odatda arzonroq fanga); bo'sh — barcha guruhlarga.
  Formula (2026-11-30, `payments/amount-due.util.ts` — yagona manba):
  `amountDue = max(0, narx × (1 − percent/100) − amount) × billable / planned − manualExcludedAmount`.
  **Summa ham foiz kabi proporsional**: oy o'rtasida qo'shilgan/chiqqan/ko'chirilgan
  o'quvchi chegirmaning darslar ulushini oladi (ilgari qisman oyda butunlay tashlanardi;
  pauzali oyda esa to'liq ayirilardi — endi u ham ulushda). Kesish/yaxlitlash o'zgarmadi
  (`round2` oxirida). O'quvchi kartasidagi chizilgan `fullAmount` (= chegirmali to'liq oy)
  va yorliqlar (`discountAmount` summary'da, `discountAmountApplied` ro'yxatda — shu
  qatorda ayirilgan ulush; `discountAmountMonthly` — sozlangan oylik) shu formuladan:
  `fullAmount × billable / planned = amountDue`. PAID qatorlar odatiy qayta hisobda
  tegilmaydi. Prod farqlari: `db/adhoc/2026-11-30-missing-payments-after-free-months.sql`
  (2-so'rov). Pul tushgan oyga yangi
  yoki o'zgargan davr qo'yib bo'lmaydi; forma qayta yuborgan o'zgarmagan davrlar
  bu tekshiruvdan o'tkaziladi.
- O'quvchining kabinet akkaunti (`users`, role=student) **bo'lmasligi mumkin**
  (import qilinganlar) — `student.user` ni doim null-tekshirib o'qing.
  `UsersService.findOne/update` bo'sh id da 404 beradi: TypeORM `where: { id: undefined }`
  shartsiz bo'lib, birinchi foydalanuvchini qaytaradi.
- Muddatlar: `dueDate` = oyning 10-sanasi, `hardDueDate` = 15-sanasi (guruh timezone'ida).
- **TO'LANGAN PUL — YAGONA QOIDA (2026-12-05, markaz egasi; `payments/paid-money.ts`)**:
  kassir chek yozgan zahoti pul TO'LANGAN. `amountPaid` = rad etilmagan
  (`pending` + `confirmed`) cheklar puli; chek yaratilganda darhol oshadi, status
  yangilanadi. Tasdiqlash (`pending → confirmed`) — faqat ichki nazorat ("rahbar
  kassadagi pulni oldi"): qarz, status, ko'chirish, ustama, ortiqcha pulga
  TEGMAYDI (o'quvchi tomonida). **USTOZ USTAMASI esa avvalgidek faqat TASDIQLANGAN
  puldan** (`confirmedPaidSql` = `amountPaid − tasdiqlanmagan qism`); tasdiqlanganda
  shu qator va undan o'tkazilgan qatorlar ustamasi qayta hisoblanadi. Ko'chirish/kredit
  cheki manbadagi tasdiqlanmagan pulni `payment_receipts.unconfirmedAmount` bilan olib
  o'tadi (avval tasdiqlanmagan qism chiqadi; `syncUnconfirmed` tasdiq/rad etishda
  zanjir bo'ylab yangilaydi, migratsiya `…083`). Rad etish pulni qaytarib oladi (`removeReceivedMoneyInTx`: kredit →
  `amountPaid` → shu qatordan o'tkazilgan cheklar rad etilib, o'sha qatordan ham →
  `refundedAmount`), ustama qayta hisoblanadi. Kutilayotgan chekni qarzdan
  ALOHIDA AYIRISH TAQIQLANADI (ikki marta ayiriladi). Ko'rinish o'zgarmagan:
  API javoblarida `amountPaid` = tasdiqlangan qism, `pendingAmount` = kutilayotgan
  qism (`splitPaidForView`, SQL `pendingPartSql`), `receivedAmount` = hisobdagi
  to'langan, `payableNow` = qarz; statistika/dashboard ham shu bo'linishda
  (`ROW_CONFIRMED` + `ROW_PENDING`). Status `paid` bo'ladi, front yonida
  "tasdiq kutilmoqda" belgisi. Prod hodisasi: student 657/597 (pending pul
  ko'chirishda 0 deb ko'rilib, tasdiqda avtomatik refund yozilgan).
  Ssenariy: `dist/src/scripts/pending-money.scenario.js` (nusxa bazada, 26 tekshiruv).
  Eski ma'lumot: `node dist/src/scripts/pending-money-backfill.js [--org=ID] [--apply]`
  (default DRY-RUN, idempotent).
- **Kim qo'lida qancha** — `GET /payments/pending-receipts/by-staff` (`receipts.view`):
  tasdiqlanmagan pul `receivedById` bo'yicha (summa, soni, eng eskisi, cheklar) —
  kamomad nazorati; xodim sahifasidagi `unsettled*` ham shu cheklar.
- **Cheklar va parallellik:** `submitReceipt` to'lov qatorini `FOR UPDATE` qulflab
  qoldiqni qayta tekshiradi (ikki xodim bir vaqtda ortiqcha qabul qila olmaydi;
  `available < 0` bo'lsa ham rad etiladi). `confirmReceipt`/`rejectReceipt` chekni
  qulflab holatini qayta tekshiradi — ikki marta tasdiqlab/rad etib bo'lmaydi.
- Status: `UNPAID` / `PARTIAL` / `PAID` — `amountPaid` va `amountDue` nisbatidan chiqadi.

**Yaratish va qayta hisoblash:**
- `ensurePayments*` — yetishmayotgan oylik qatorlarni yaratadi. **Kelajak oy uchun
  qator yaratilmaydi** (chegara — joriy oy), shuning uchun keyingi oy narxi tabiiy ravishda
  yangi narxda hisoblanadi. `@Cron` **har kuni 00:10 Toshkent** (`generateMonthlyPayments`,
  idempotent — server 1-sanada o'chiq bo'lsa ham keyingi kuni yaratiladi). Yozish
  `INSERT … ON CONFLICT DO NOTHING` (bitta to'qnashuv to'plamni bekor qilmaydi),
  har bir o'quvchi/guruh hisobi alohida try/catch.
- `recalcOpenPaymentRows` — odatda faqat `status != PAID` qatorlarni yangilaydi.
  PAID qator faqat `includePaid` bilan keladi va faqat **dars soni kamayganda**
  qayta hisoblanadi (guruh erta yopildi, pauza); `force` (ko'chirishda maqsad guruh,
  pauza o'chirilganda) — shartsiz.
  - Dars qolmagan oy: pul ham, rad etilmagan **chek** ham bo'lmasa — **o'chiriladi**;
    aks holda qarz 0, to'langan pul `creditAmount` ga.
  - Yangi qarz to'langandan kam bo'lsa farq **`creditAmount` ga** (jimgina kesilmaydi)
    va oxirida `applyStudentCredit` bilan boshqa qarzlarga o'tadi.
- **Qator manbasi — a'zolik oynalari, junction emas** (2026-11-30, prod student 666:
  oktyabrda L-2→L-5→L-3 ko'chirilgan, `freeMonths` oshirilib-qaytarilgach L-2/L-5 oktyabr
  qatorlari yo'qoldi). `ensurePaymentsForStudents` guruhlarni junction ∪ oynaga tegadigan
  `student_group_enrollments` dan oladi (`billingGroupsForStudents`), `ensurePaymentsForGroupMembers`
  ham. O'quvchi doirasidagi qayta hisob (`recalculateOpenPaymentsForStudent` — tekin oy, chegirma,
  shaxsiy narx, guruhlar) qatorni **o'chirib qayta yaratmaydi**: darsi qolmagan, lekin shu oyga
  a'zolik oynasi bor qator 0 qarz bilan qoladi (`keepEnrolledRows`) va 0/0 "paid" qator keyingi
  hisobda yana yangilanadi. Birorta **chek** (rad etilgani ham) bor qator hech qachon o'chmaydi.
  Sof qarorlar — `payments/payment-recalc.util.ts` (+ `.spec.ts`, jest `@/` alias tuzatildi);
  ssenariy — `dist/src/scripts/payments-recalc-enrollments.scenario.js` (nusxa bazada, 26 tekshiruv).
  Yo'qolgan qatorlarni topish (faqat SELECT): `db/adhoc/2026-11-30-missing-payments-after-free-months.sql`.
- `recalcOpenPaymentRows` faqat **o'zgargan** qatorlarni yozadi; har birini
  `FOR UPDATE` bilan qulflab, o'qilgandan beri `amountPaid/refundedAmount`
  o'zgarmaganini tekshiradi (parallel tasdiqlangan chekni ustidan yozmaydi).
  O'qituvchi komissiyasi faqat pul o'zgargan (guruh, oy) juftliklari uchun, bir
  martadan va ketma-ket qayta hisoblanadi. Guruh taqvimi (jadval tarixi, pauza,
  bayram), chegirma tarixi va asosiy guruh bitta operatsiya davomida keshlanadi
  (`resetBillingCaches`). Oyligi berilgan oyning carryover'i `pg_advisory_xact_lock`
  ostida yoziladi (ikki marta yozilmaydi).
- Jadvalni o'tgan sanadan o'zgartirish (`scheduleEffectiveFrom`) shu oraliqda
  davomati bor dars yangi jadvalda yo'qolsa — 422.
- O'quvchi shu oyning o'zida qaytsa joriy oy (PAID ham) majburan qayta hisoblanadi.
- **Pul hech qachon izsiz yo'qolmaydi** (2026-09-27): qarzdan ortiq pul har doim
  `creditAmount` (o'quvchining kredit balansi), `transferredOutAmount` (boshqa
  qarzga/guruhga o'tdi) yoki `refundedAmount` (FAQAT kassir "pulni qaytardim"
  degan — `PUT /payments/refund-credit/student/:id`) ga yoziladi. Tizim hech qachon
  o'zi `refundedAmount` yozmaydi (2026-12-05). Hisob: Σ rad etilmagan cheklar =
  `amountPaid + refundedAmount + transferredOutAmount + creditAmount`. Cheki bor qator o'chirilmaydi
  (`payment_receipts` FK `ON DELETE CASCADE` — chek ham o'chib ketardi).
- **Davomat to'lovni o'zgartirmaydi**: `recalcPaymentForAttendanceChange` faqat
  `lessonsExcused` (ma'lumot) ni yangilaydi. Ilgari u PAID qatorni ham bugungi
  narx/oyna bilan qayta hisoblab, soxta "qaytariladigan pul" yozardi.
- **Shaxsiy narx HAR GURUHDA alohida va oyga bog'langan** (2026-11-20, migratsiya
  `…075`): `student_group_fees (studentId, groupId, fromMonth, monthlyFee)`,
  `StudentGroupFeeService`, `resolvePersonalFeeForMonth(student, oy, groupId)`. Qoida
  chegirma bilan bir xil, lekin guruh bo'yicha: shu oy uchun SHU guruhda pul olinmagan
  bo'lsa — shu oydan (va shu guruh qatorlari force qayta hisoblanadi — 0/0 "paid" qator
  ham), olingan bo'lsa — keyingi oydan. Qator yo'q — guruh narxi; yangi qo'shilgan yoki
  ko'chirilgan guruhga narx o'zi o'tmaydi. DTO: `groupFees: [{groupId, monthlyFee}]`;
  `GET /students/:id` → `groupFees` (joriy + `upcoming*`). `students.monthlyFee` endi
  faqat eski front uchun nusxa (hamma guruhda bir xil bo'lsa o'sha, aks holda 0); eski
  front yuborgan farqli `monthlyFee` — barcha hozirgi guruhlarga. Lead'ning yagona
  narxi `transfer-to-student` da tanlangan guruhlarga. `student_base_discounts.monthlyFee`
  endi yozilmaydi (faqat tarix). Backfill eski hisobni o'zgartirmaydi: tarix har bir
  guruhga nusxalangan (prod: 2063 qatorda 0 farq).
- **`payments.creditAmount` — o'quvchining kredit balansi** (`…075`, 2026-12-05 dan
  ortiqcha pulning YAGONA joyi): chek, ko'chirish, chiqarish, to'xtatish, qayta hisob,
  chegirma — qarzdan ortgan pul shu yerga. `applyStudentCredit` uni o'quvchining BOSHQA
  ochiq qarzlariga eskidan yangiga (oy teng bo'lsa avval o'sha guruh) ko'chirish cheki
  (`transferFromPaymentId`) bilan yozadi, manbada `transferredOutAmount` ga o'tadi. Qarz
  qolmasa kutadi — kunlik cron (00:10) `applyAllStudentCredits`. Shaxsiy narx olib
  tashlanganda `overpayment=carry` (default) / `refund` — qarzlardan qolgan qism
  qaytarilgan deb belgilanadi.
- **Summadagi chegirma fanga bog'lanmagan bo'lsa** (doimiy `discountAmount` yoki
  `groupId` siz davr) — o'quvchining umumiy to'lovidan **bir marta**: shu oydagi
  "asosiy" guruh (a'zolik oynasi eng erta boshlangani, teng bo'lsa kichik id)
  to'loviga yoziladi (`primaryGroupForMonth`); boshqa guruh qatorlarida 0.
  `discountAmountApplied` / summary `discountAmount` shuni ko'rsatadi. Foizli
  chegirma har guruhda qoladi.
- **Qarz qayta oshsa** (pauza bekor qilindi, sana uzaytirildi) shu qatordagi
  `creditAmount` avval qarzni yopishga qaytadi. `refundedAmount` (qo'lda qaytarilgan,
  kassadan chiqqan) tegilmaydi.
- Chegirma yig'indisi 100% dan oshsa xato **tashlanmaydi** — 100% qo'llanib log
  yoziladi (aks holda bitta o'quvchi oylik cron'ni to'xtatardi). Chegirma davri
  qo'shilganda/o'zgarganda/o'chirilganda o'quvchining ochiq to'lovlari darhol
  qayta hisoblanadi; pul (yoki `pending` chek) bor oyga tegadigan o'zgarish — eski
  oraliq ham, yangisi ham — bloklanadi.
- Oyna: oxirgi 3 oy (`maxMonthsBack`, `openPaymentsWindow`).
- **`GET /payments` va eksport qayta HISOBLAMAYDI** (2026-11-28): ilgari har ochilishda
  `ensurePaymentsBeforeListing` butun tashkilotning ochiq qatorlarini qayta hisoblardi
  (prod org 27 — 647 qator, sahifa sekin ochilardi). Endi bu zaxira `syncOpenPayments`
  da: tungi cron (00:10, `syncOpenPaymentsForAllOrganizations` — o'zgarish bo'lsa
  `warn` log), "Yangilash" tugmasi `POST /payments/recalculate` (`payments.recalculate`,
  `centerId` ⊕) va `dryRun`. Summani o'zgartiradigan **yangi amal yozilsa, qayta
  hisobni o'zi chaqirishi shart** — ro'yxat endi buni yopib qo'ymaydi.
  `recalculateOpenPaymentsForGroup` avval guruhning FAOL a'zolari uchun yetishmagan
  qatorlarni yaratadi (`ensurePaymentsForGroupMembers`): tugash sanasi uzaytirilsa,
  butun oyni yopgan pauza o'chirilsa, bo'sh oyga dars tushsa. Bayram — `syncOpenPayments`.
  Ssenariy (lokal, API orqali, har qadamdan keyin drift = 0): narx, chegirma, qisman
  to'lov, pauza, bayram, jadval 3→4, to'xtatish, sanani qisqartirib-uzaytirish, oylik pauza/bayram.
- Solishtirish (faqat o'qiydi): `node dist/src/scripts/payments-drift.js [--org=ID] [--verbose]`
  — har tashkilotda yaratiladigan/o'zgaradigan/o'chadigan qatorlar. Deploy'dan keyin
  billing qoidasi o'zgargan bo'lsa ham shu bilan ko'rinadi (2026-11-28 lokal: 1 ta —
  eski qoidadagi `lessonsPlanned`).
- Chaqiruv nuqtalari: guruh sanasi/jadvali o'zgarganda, o'quvchi tahrirlanganda,
  davomat o'zgarganda (`recalcPaymentForAttendanceChange` — bu **PAID** larga ham tegadi
  va kerak bo'lsa refund yozadi), `PUT /payments/calculate/:id`.

**Chek/receipt oqimi (`payment_receipts`):**
`pay-partial` / `mark-as-paid` → `PENDING` receipt (admin olsa darhol `CONFIRMED`) —
`payment.amountPaid` SHU ZAHOTI oshadi. `receipts.confirm` faqat holatni o'zgartiradi;
rad etilsa pul qaytarib olinadi (yuqoridagi "yagona qoida").
- `invoiceNo` — markaz ichida ketma-ket, oyning birinchi chekida biriktiriladi;
  keyingi qisman to'lovlar `1 → 1-A → 1-A-B` ko'rinishida davom etadi.
- `transactionNo`, `balanceBefore/After`, `paymentMethod` (`CASH/CARD/BANK_TRANSFER/ONLINE`).
- Qabul qilgan xodim komissiyasi (`receiverCommission*Snapshot`) — manager/reception uchun,
  qabul paytida snapshot olinadi.
- Ortiqcha pul: `amountDue` pasaysa `amountPaid` kesiladi va farq `creditAmount` ga yoziladi.

**Eksport:** `GET /payments/export` — ExcelJS (`payments-excel.util.ts`), `Content-Disposition` orqali fayl nomi.
Har oy alohida varaq; ustunlar: №, Ism Familiya, Narxi, Cheg, Berdi, Qarz, T-sana, Kv-ya, Imzo (`teacherId` bo'lmasa
yana O'qituvchi). Narxi − Cheg − Berdi = Qarz; reestr qatorida Narxi = o'quvchining o'z qismi, Imzo ustunida "Reestr".
Pastda Jami / Mentor / Markaz: Mentor = Berdi × shu oydagi o'qituvchi foizi (`teacherShareRates`; tasdiqlanmagan pul ham,
reestr ulushisiz — shuning uchun oylikdan farq qilishi mumkin), Markaz = qolgani.

### 6.4 O'qituvchi daromadi va maoshlar

**Oy — ISH oyi** (migratsiya `…053-SalaryWorkMonth`, 2026-09 dan). `staff_salaries.forMonth`,
`teacher_monthly_earnings.forMonth` va o'quvchi to'lovining `payments.forMonth` — bitta oy:
iyun oyligi iyunda turadi, pul iyulda berilsa ham. Ilgari bu to'lov oyi edi (iyun ishi →
"Iyul" qatori) — chalg'itgani uchun o'zgartirildi.

- `teacher_monthly_earnings` (unique: teacher+forMonth):
  `totalEarning = baseSalarySnapshot + commissionAmount + carryOverCommission`.
  Komissiya — shu oy uchun o'quvchilardan **tushgan pul** (PAID + PARTIAL `amountPaid`) × foiz.
  2026-12-05 dan `amountPaid` tasdiq kutayotgan chekni ham o'z ichiga oladi, lekin ustama
  bazasi — faqat TASDIQLANGAN qism (`confirmedPaidSql`, markaz egasi: "tasdiqlanmagan pul
  faqat o'quvchi hisobida to'langan"). Tasdiqlanganda ustama qayta hisoblanadi (oylik
  berilgan bo'lsa — "kech tushgan pul" qoidasi). Prognoz: `estimate = calculated +
  kutilmoqda + to'lanmagan` ulushlari. Menejer/qabulxonaning o'z
  komissiyasi esa TASDIQLANGAN cheklardan (topshirmagan pulga ulush yo'q).
- **Har to'lovda qayta hisoblanadi** (`triggerTeacherEarningsRecalcForPayment`, fire-and-forget).
  Joriy oy o'quvchilar to'lagan sari o'sib boradi; kelajak oyga oldindan to'lov o'sha oy
  ochilganda hisoblanadi.
- **Kech tushgan pul O'Z OYIGA** (2026-11-29, markaz egasi): oylik berib bo'lingan oy uchun
  keyin pul kelsa (qarz to'landi, chek tasdiqlandi) — ulushi **o'sha oy** oyligiga qo'shiladi:
  `calculateTeacherEarningsForMonth` farq > 0 bo'lsa oylik qatorini `partial` qilib ochadi va
  oddiy (ochiq oy) yo'ldan hisoblaydi → `baseSalary` oshadi, farq "beriladigan qoldiq" bo'lib
  o'sha oy tabida ko'rinadi, admin uni berib yopadi. Kamaysa — berilgan oylik **tegilmaydi**
  (muzlagan holicha). Ssenariy (lokal, API): sentabr oyligi 1 764 000 berilgan, sentabr qarzi
  370 000 noyabrda to'landi → sentabr 1 949 000, `partial`, qoldiq 185 000, carryover yo'q.
- Eski carryover'lar (`teacher_commission_carryovers`, ilgari muzlagan oydan keyingi
  to'lanmagan oyga o'tkazilgan) saqlanadi va o'sha qoida bilan o'qiladi; yangi carryover endi
  yozilmaydi. Hisoblangan-bo'lgan summa =
  snapshot komissiyasi + shu oydan chiqqan carryover'lar — bitta pul ikki marta sanalmaydi.
- **"Muzlatilgan" = `isSalaryFrozen`** (`salary-math.ts`, 2026-11-27): o'tgan oy + `paid` +
  haqiqiy pul berilgan (`paidAmount > 0`) — yoki pul ham ushlanma ham yo'q (eski import).
  **Avans bilan yopilgan oylik muzlamaydi**, joriy oy ham: yangi chek shu oyga qo'shiladi,
  `baseSalary` oshadi, holat yana `unpaid/partial`, ochiq avanslar `resync` bilan qo'llanadi.
  Ilgari avans oylikni to'liq qoplasa qator 'paid' bo'lib qotib, keyingi pul qo'llanmagan
  carryover'da qolardi (prod org 38). Ochiq oyda: shu oydan chiqib hech qayerga
  qo'shilmagan carryover o'chadi (pul `gross` da qayta sanaladi), boshqa oyga qo'shilgani
  komissiyadan ayiriladi (`50% × tushum − o'tkazilgan`); carryover faqat muzlagan oydan olinadi.
- **Avans faqat o'z oyida** (2026-11-28, markaz egasi talabi, `rebuildUserTx`): avans o'zi
  berilgan oy (`sourceForMonth`) oyligiga TO'LIQ yoziladi, oylikdan ko'p bo'lsa ham o'zi ko'chmaydi —
  `overAmount` (javoblarda) ogohlantiradi, admin `POST /staff/advances/carry {userId, forMonth}`
  bilan ortig'ini keyingi oyga o'tkazadi (oxirgi avansdan, kerak bo'lsa ikkiga bo'linadi).
  Jarima — eskidan yangiga, sig'gancha. Muzlagan oylik ushlanmalari tegilmaydi.
- **Taxminiy oylik**: `GET /staff-salaries/forecast?userId&forMonth` (`payroll.view|staffPerformance.view|payroll.pay`)
  — o'qituvchi guruhlarida shu oy uchun to'lashi kerak / to'langan / tasdiqlash kutilmoqda /
  to'lanmagan (o'qituvchi almashgan guruhda kunlar ulushi) va ustoz ulushi, `estimate`, `advanceGiven`.
  Ro'yxat qatorida `forecast{pendingShare, unpaidShare, estimate}`, batafsilda `forecast`.
- **O'tkazma manbasi** (migratsiya `…077`): `teacher_commission_carryovers.paymentId/receiptId/
  studentId/groupId` — qayta hisobni boshlagan to'lov (`sourcePaymentId`), eskilari vaqt bo'yicha.
- **Batafsil hisob**: `GET /staff-salaries/details?userId&forMonth` va `/:id/details`
  (`StaffSalaryDetailsService`, faqat o'qiydi): guruh bo'yicha ustama, o'tkazmalar sababi bilan,
  mukofot/jarima, avanslar (qaysi oydan qancha), berilgan pullar, yakuniy hisob.
- Holat — `salaryStatusOf`: `paid + avans >= topgani` → `paid`, lekin 0 so'mlik oylik `paid` emas.
- `StaffDeductionsService.resync(salaryId, {baseSalary?})` — oylikni ushlanmalar bilan moslashning
  yagona joyi (releaseExcess → applyOutstanding → holat), xodim bo'yicha `pg_advisory_xact_lock`
  ostida: chek tasdig'idagi fire-and-forget hisob va ro'yxat bir vaqtda avansni ikki marta ushlamaydi.
- Bir martalik tuzatish: `node dist/src/scripts/recalc-teacher-salaries.js [--apply] [--org=ID] [--all]`
  (default dry-run, idempotent). Ssenariy testi: `dist/src/scripts/salary-advance-recalc.scenario.js`
  (faqat nusxa bazada, 19 tekshiruv). Skriptlar `TELEGRAM_DISABLED=true` bilan bot ko'tarmaydi.
- Qisman to'langan / to'lanmagan oy — daromad bilan sinxronlanadi (`baseSalary = totalEarning`).
- **Oylik va komissiya foizi oyga bog'langan** (`user_pay_periods`, `UserPayService`,
  `UserPayModule`): `PUT /users/:id` da o'zgarsa **shu oydan** kuchga kiradi,
  oldingi oylar (keyin kech to'langan o'quvchi puli — carryover ham) eski foizda.
  Jadval bo'sh — `users.salary/commissionPercentage`; birinchi o'zgarishda eski
  qiymat oldingi oy uchun yoziladi.
- `staff-salaries` — xodim oylik maoshi va unga qilingan to'lovlar. Statik maoshli xodim
  (qabulxona) — tizimga qo'shilgan oyidan boshlab; menejer/qabulxona komissiyasi —
  shu oyda tasdiqlangan cheklardan.

### 6.5 O'quvchi (`students`)

Status o'tishlari qat'iy (`ALLOWED_STATUS_TRANSITIONS`):

```
new     → active, ignored
active  → stopped, finished
stopped → active, finished
ignored → new, active
finished→ active
```

- `stopped`/`ignored` ga o'tishda `returnLikelihood` **majburiy**; izoh mavjudiga qo'shiladi.
- `activatedAt` — **birinchi** faollashish (new/ignored → active) sanasi, o'tgan
  oylarning quyi chegarasi. **Qaytishda (stopped/finished → active) qayta
  yozilmaydi** — ilgari yozilardi va to'xtashdan oldingi oylar qarzi o'chib ketardi.
- **Qayta faollashtirish sanasi** (2026-11-11): qaytishda (stopped/finished → active)
  body `returnDate` (default bugun) va ixtiyoriy `groupId`. Quyi chegara — status
  o'zgargan kun (`stopped`: `stoppedAt`; aks holda oxirgi `status_changed` voqeasi —
  `effectiveDate` yoki `occurredAt`), `GET /students/:id/reactivation`
  (`students.changeStatus`) uni `statusChangedOn` qilib beradi (+ `today`, `groups`).
  Shu kun tanlansa uzilish yo'q (xato bosilgan status bekor bo'ladi); keyingi kun —
  oradagi kunlar to'lovga kirmaydi (`finished` da ochiq oynalar status kuni yopilib,
  `returnDate` dan qayta ochiladi), oraliqda `present/late` bo'lsa — 422 `returnDate`.
  O'tgan oydan qaytsa o'sha oydan beri qatorlar yaratilib, force qayta hisoblanadi.
  Davom etadigan (tugamagan) guruhi yo'q va `groupId` berilmagan bo'lsa — 422 `groupId`
  (yagona guruhidan chiqarilgan o'quvchi junction'da guruhsiz qoladi).
- To'xtatgan o'quvchini `transfer` qilish noto'g'ri holat beradi (status `stopped`
  qoladi, to'lov yaratilmaydi) — front unga ko'chirish tugmasini ko'rsatmaydi,
  qaytarish qayta faollashtirish orqali.
- **To'xtatish sanasi** (2026-10-30): `change-status?status=stopped` body `stopDate`
  (exclusive, o'tgan kun bo'lishi mumkin, default bugun). Bugundan keyin, ochilishdan,
  `activatedAt` va ochiq a'zolik boshlanishidan oldin — 422; shu kundan keyin
  `present/late/excused` davomati bo'lsa (bugungi ham) — 422, eng erta sana bilan (`assertNoMarksFrom`). To'lovlar to'xtatish
  OYIdan qayta hisoblanadi (o'tgan oy bo'lsa `recalcOpenPaymentRows` force).
- To'xtatishda (`stopped`) o'quvchining **barcha a'zolik oynalari yopiladi**
  (`leftAt` = bugun), qaytishda har bir guruhda **yangi oyna** ochiladi — to'xtab
  turgan davr to'lovga kirmaydi. `stoppedAt` ham saqlanadi (joriy oy chegarasi).
- **Tahrirda guruh faqat qo'shiladi** (2026-10-26, `assertNoOngoingGroupRemoved`):
  `PUT /students/:id` dagi `groupIds` tugamagan joriy guruhni tushirib qoldirsa
  — 422 `groupIds`. Guruh almashtirish faqat `POST /students/transfer` orqali
  (aks holda pul kreditga tushib, yangi guruhda to'liq qarz
  yozilardi). Tugagan guruhni ro'yxatdan olib tashlash mumkin. Shunchaki chiqish —
  pastdagi `leave-group`.
- **Bitta guruhdan chiqish** (2026-11-05): `POST /students/:id/leave-group`
  (`students.changeStatus`, `StudentsService.leaveGroup`) `{ groupId, stopDate?,
  returnLikelihood?, reason? }`. Faqat `ACTIVE` o'quvchi va tugamagan guruh.
  `stopDate` exclusive, default bugun, kelajak bo'lolmaydi; shu kundan boshlab SHU
  guruhda `present/late/excused` bo'lsa — 422 (bugun uchun ham: bugun kelgan bo'lsa ertaga
  chiqariladi). A'zolik yopiladi, junction'dan o'chadi, shu guruh to'lovlari sanagacha
  qayta hisoblanadi (ortiqcha pul `creditAmount` ga → boshqa qarzlariga; javobda
  `creditAmount`; qarz shu guruhda qoladi),
  boshqa guruhlar tegilmaydi (faqat summadagi chegirma to'liq oyli guruhga o'tishi
  mumkin). Oxirgi tugamagan guruhi bo'lsa `returnLikelihood` majburiy va o'quvchi
  `stopped` bo'ladi; junction'dan o'chgani uchun qaytganda bu guruh qayta ochilmaydi.
  Refund va shu guruhdagi boshqa oylar qarzi avtomatik yopishtirilmaydi.
- Guruhga qo'shilgan/chiqqan sana — `student_group_enrollments` (pastda 6.5.1).
  `students_groups_groups.joinedAt` faqat eski ma'lumot uchun zaxira.
- Chegirma davrlari: `POST/PUT/DELETE /students/:id/discount-periods`;
  to'langan oyga tegadigan o'zgarish bloklanadi.
- **Adashib qo'shilgan guruh** (2026-11-24, `removableGroupIds`): tahrirda olib tashlanadi —
  `new/ignored` o'quvchida istalgani, boshqalarda oxirgi 30 kunda qo'shilgan (ko'chirilmagan);
  ikkalasida ham davomat, pul, chek bo'lmasligi shart. A'zoligi va to'lanmagan qatorlari
  o'chadi (`eraseMistakenGroup`). Faol o'quvchi guruhsiz qolmaydi.
- **Doimiy chegirma guruh bo'yicha** (2026-11-24, migratsiya `…076`): `student_base_discounts.groupId`
  (NULL — barcha guruhlar, har doira o'z tarixiga ega, qo'shiladi). DTO `baseDiscounts`
  (to'liq ro'yxat). `students.discount*` — faqat "barcha guruhlar"niki.
- **Chegirmani o'chirish** (`PUT /students/:id` `clearDiscount: true`): shu oydan, pul olingan
  bo'lsa ham; shu oy qatorlari force qayta hisoblanadi, davrlar shu oyda kesiladi, oldingi
  oyda boshlangan tekin davr tegilmaydi.
- `students.monthlyFee` — ESKI front uchun nusxa; shaxsiy narx guruh bo'yicha (6.3).
- **Shaxsiy narx ruxsati** (2026-11-20): `students.personalFee` — hech bir presetda yo'q,
  default faqat admin (`*`). Ruxsatsiz `monthlyFee` ni o'zgartirish (`POST/PUT /students`,
  `POST/PUT /leads`, `transfer-to-student`) — 403; o'zgarmagan qiymat o'tadi
  (`common/permissions/personal-fee.util.ts`, tekshiruv controller/leads servisida).
- **Adashib yozilgan shaxsiy narxni olib tashlash** (`StudentPersonalFeeService`, bitta
  GURUHDA): `POST /students/:id/personal-fee/clear[/preview]` `{ groupId, fromDate,
  overpayment?: refund|carry }` (default — faollashgan kun; 2026-11-24 dan aniq SANA, oy
  o'rtasi ham: har dars o'z sanasidagi narxda — `resolveBaseFeeForLessons`). `StudentGroupFeeService.clearFrom`:
  shu guruhda shu sanadan narx 0 (oldingi darslar eski narxda — kerak bo'lsa baseline qatori),
  keyin `rebillAfterBackdating` faqat shu guruh (PAID ham). Guruh narxi qimmat — farq
  qarz; arzon — ortiqcha pul avval boshqa qarzlarga, qolgani `carry` (default) da
  `creditAmount` → keyingi oylar, `refund` da `refundedAmount`. Preview: `computeMonthBilling({ personalFeeClearedFrom })`.
- **Tizim rolini reset** — `POST /roles/:id/reset` (`RolesService.reset`): nomi va
  ruxsatlari `role.presets.ts` ga; `GET /roles` da `canReset` / `isDefault`.
- **Birinchi N oy tekin** (`students.freeMonths`, migratsiya `…069`, 0 — yo'q):
  davr o'quvchining birinchi darsidan (barcha guruhlar bo'yicha
  `max(joinedAt, activatedAt, group.startDate)` ning eng ertasi) N kalendar oy,
  `[from, from + N oy)` — 17-okt + 1 → 17-noyabrgacha. Bu oraliqdagi darslar
  `lessonsBillable` ga kirmaydi (`lessonsPlanned` o'zgarmaydi), ya'ni chegara
  oyi proratsiya bo'ladi; to'liq tekin oy uchun qator yaratilmaydi. Keyin
  qo'shilgan guruh ham, to'xtab qaytgan o'quvchi ham davrni qayta boshlamaydi.
  `PaymentsService.resolveFreeWindow`; `GET /students/:id` da `freeWindow`.
  O'zgartirish eski/yangi oraliqqa pul (yoki `pending` chek) tushgan bo'lsa —
  422 `freeMonths`. Tekin qismga o'qituvchi komissiyasi yo'q (pul tushmagan),
  summadagi chegirma chegara oyida darslar ulushida (proporsional).
- Fan: cheklanmagan ro'yxat — `student_subjects` (migratsiya `…068`, `secondSubjectId`
  o'chirildi). DTO: `subjectIds: number[]` (birinchisi `subjectId` ga nusxa);
  faqat `subjectId` kelsa (eski front) asosiy fan almashadi, qolganlari saqlanadi.
  Javobda `subjects: {id,name}[]` (asosiysi birinchi). Faqat qabul uchun ma'lumot —
  to'lovga ta'sir qilmaydi; `subjectId` filtri barcha fanlarni tekshiradi.
- **Telefon o'quvchilarda unique emas** (migratsiya `…066`): bir oiladan bir nechta
  o'quvchi bitta raqam bilan yoziladi. `users.phone` faqat xodimlar orasida unique
  (`UQ_users_phone_staff`, `WHERE role <> 'student'`); kirish `login` orqali.
- Telefon bazada har xil yozilgan (`97-752-20-14`, `+998…`); yangi front `+998XXXXXXXXX`
  yuboradi. `search` (o'quvchi) va lead `phone` filtri raqamlarni raqamlar bilan solishtiradi.

### 6.5.1 A'zolik oynasi va boshqa guruhga ko'chirish (MUHIM)

Jadval `student_group_enrollments` — o'quvchining bitta guruhdagi **a'zolik
oynasi**. Junction (`students_groups_groups`) faqat "hozir qaysi guruhda"
degan savolga javob beradi va o'quvchi chiqarilganda o'chadi; bu jadval esa
tarixni saqlaydi va **to'lov proratsiyasining chegaralarini beradi**:

| Ustun | Ma'no |
|---|---|
| `joinedAt` | guruhga qo'shilgan sana, **inclusive** — o'sha kungi dars to'lovga kiradi |
| `leftAt` | guruhdan chiqqan sana, **exclusive** — o'sha kungi dars KIRMAYDI. `null` — hali a'zo |
| `transferredToGroupId` / `transferredFromGroupId` | ko'chirish zanjiri |

- Bir juftlik uchun bir nechta oyna bo'lishi mumkin (chiqib, qaytib kelgan);
  ochiq oyna (`leftAt IS NULL`) esa bittadan ortiq emas (partial unique index).
  Bir oyda ikkita oyna bo'lsa (A→B→A) to'lov darslari **oynalar birlashmasi**
  bo'yicha filtrlanadi (`resolveWindowsForMonth`) — oradagi uzilish uchun pul
  so'ralmaydi; ko'chirishda maqsad guruhning mavjud qatori majburan qayta hisoblanadi.
- `computeMonthBilling` har doim shu oynani o'qiydi (`resolveEnrollmentWindow`)
  va `joinedAt`/`leftAt` ni chegara qilib qo'yadi. Shu sabab **qayta hisoblash
  (`recalcOpenPaymentRows`) ketgan guruhning proratsiyasini bekor qilmaydi**.
  Oyna topilmasa junction'dagi eski `joinedAt` ga, u ham bo'lmasa
  `activatedAt`/`group.startDate` ga qaytiladi.
- Davomat ham shu chegarada: oynadan tashqaridagi darsga davomat yozilmaydi
  (400), lekin ketgan o'quvchi jurnalda tarix uchun **ko'rinib turadi**
  (`leftAt` bilan, faqat o'qish uchun).

**Ko'chirish** — `POST /students/transfer` (`students.transfer` ruxsati),
`StudentsService.transferStudents`. Uchta hayotiy holatni qoplaydi: guruh
yopilishi (`closeSourceGroup: true` — tugash sanasi ko'chirish kuniga tortiladi),
oy o'rtasida boshqa guruhga o'tish, kurs tugab keyingi bosqichga o'tish
(o'quvchi `finished` → `active`).

Pul qismi — `PaymentsService.settlePaymentsForTransfer`:

1. eski guruh `leftAt` gacha qayta hisoblanadi (**PAID** qatorlar ham);
2. yangi guruh uchun `joinedAt` dan prorate qilingan qator yaratiladi —
   oyna tufayli qo'shilishdan oldingi oylarga qarz **yozilmaydi**;
3. eski guruhga ortiqcha to'langan pul `payments.transferredOutAmount` ga
   yoziladi va yangi guruh to'loviga **tasdiqlangan chek** bilan o'tkaziladi
   (`payment_receipts.transferFromPaymentId`, `paymentMethod` bo'sh, qabul
   qiluvchi komissiyasi yo'q — kassaga yangi pul tushmagan);
4. yangi guruhda yopadigan qarz qolmasa — qoldiq `creditAmount` ga o'tadi va
   o'quvchining boshqa qarzlariga yoziladi (2026-12-05: avtomatik qaytarish yo'q;
   pending chek ham to'langan — student 657). `refundedAmount` = pul kassadan chiqdi,
   `transferredOutAmount` = pul markazda qoldi; ikkalasi aralashtirilmaydi;
5. **eski guruhdagi qarz o'sha guruhda qoladi** — ko'chirish bloklanmaydi.
6. **davomat bitta guruhda bo'ladi** (2026-10-13): ko'chirish sanasidan
   boshlab eski guruhda yozilgan davomat **o'chiriladi** (pul hisobidan keyin —
   hisob yiqilsa davomat yo'qolmaydi; o'chirilganlar baribir `leftAt` dan keyin,
   ya'ni eski guruh hisobiga kirmaydi). Bugungi sana ham shunga kiradi. Sana istalgancha orqaga qo'yilishi mumkin:
   o'tgan darslarning puli ham, o'qituvchi foizi ham yangi guruhga o'tadi
   (komissiya to'lov qatorining guruhiga qarab avtomatik qayta hisoblanadi).
   `POST /students/transfer/preview` ga `transferDate` berilsa har o'quvchi
   uchun `attendanceAfterDate` (o'chiriladigan yozuvlar soni) qaytadi — front
   o'tmishdagi sanada ogohlantiradi. Natijada `deletedAttendance`.

Natijada ko'chirilgan oy uchun `A + B = bitta oylik narx`. O'qituvchi
komissiyasi to'lov qatorining guruhiga bog'langani uchun avtomatik bo'linadi:
eski o'qituvchi o'tgan darslar uchun foizini saqlaydi.

Orqaga sanalangan ko'chirishda `ensurePayments` oynasi ko'chirish oyidan
bugungacha kengaytiriladi (aks holda o'rtadagi oylar uchun qator yaratilmasdi).

### 6.5.4 Sobiq guruhlar va davomat tarixi (2026-10-30)

- `GET /students/:id/attendance` (`attendance.view`, `StudentAttendanceService`):
  BARCHA guruhlardagi davomat (ko'chirilgan/tugagan ham) — `groups` (davr,
  kimga ko'chirilgan, soni) + `items` (har belgi, kim qo'ygani). Ota-ona bilan
  bahs uchun.
- `GET /groups/:id/members` (`groups.view`, `GroupMembersService`): guruhda
  o'qigan hamma (a'zolik oynalaridan) — sobiqlar ham; `debt` (olinishi kerak,
  tasdiq kutayotgan chek ayirilgan) va `pending` faqat `payments.view` bilan.
- `PUT /payments/pay-debt/student/:id` ga `groupId` — faqat shu guruhning ochiq
  oylariga taqsimlaydi (sobiq guruh qarzini guruh sahifasidan qabul qilish).
- `GET /groups?status=new,started|finished` — faol / tugagan guruhlar alohida
  (front default — faol). Tugagan guruh jurnali va a'zolari ochiladi (faqat o'qish).

### 6.5.5 Guruhni yakunlash (2026-10-30)

`POST /groups/:id/finish` (`groups.changeStatus`; ko'chirish bo'lsa `students.transfer`
ham, `GroupFinishController` → `StudentsService.finishGroup`):
`{ endDate, targetGroupId?, studentIds?, reason? }`.
- `endDate` — OXIRGI dars kuni (inclusive): bugundan keyin, guruh boshlanishidan va
  tashkilot ochilishidan oldin emas; undan keyin davomat bo'lsa — 422.
- Hamma tekshiruv yozishdan OLDIN (DB tranzaksiya emas — servislar o'z repo'lari bilan).
- Belgilanganlar `transferStudents` bilan `endDate + 1` kundan ko'chadi; `new` maqsad
  guruh avtomatik boshlanadi (tugash sanasi va xona shart). Qolganlar guruh bilan
  `finished` bo'ladi, qarz shu guruhda qoladi.
- `closeGroupOn`: `changeStatus(FINISHED)` o'tgan `endDate` da erta qaytadi, shuning
  uchun o'quvchilar holati va to'lovlar (PAID ham) aniq qayta hisoblanadi.
- ⚠️ `repo.query('UPDATE … RETURNING')` TypeORM'da `[rows, rowCount]` qaytaradi —
  `returningRows()` (`shared/utils/returning-rows.ts`). Ilgari shu sabab muddati
  o'tib avtomatik yopilgan guruh o'quvchilari `finished` bo'lmasdi.

### 6.5.3 O'quvchi tarixi (`student-history`, 2026-10-13)

`GET /students/:id/timeline` (`students.view`) — o'quvchi bilan bo'lgan hamma
narsa, yangidan eskiga, bitta javobda. `StudentTimelineService` **ikki manbani**
birlashtiradi:

1. **Mavjud jadvallar** (eski tarix ham ko'rinadi): a'zolik oynalari, cheklar,
   `refundedAmount`, chegirma davrlari (**`fromMonth` bo'yicha** — forma har
   saqlanganda qayta yoziladi, `createdAt` ishonchsiz), `student_base_discounts`,
   tavsiya, Telegram, davomatdagi `absent/late/excused`.
2. **`student_events` jurnali** — boshqa joyda izi qolmaydiganlar, muallifi
   (`actorId`) bilan: `status_changed` (`changeStatus`), `profile_updated`
   (`update`, faqat o'zgargan **maydon nomlari**, qiymatlar yozilmaydi),
   `transferred` (`transferStudents`, summalar bilan), `payment_excluded`
   (`applyExclusion`).

- `StudentEventsService.log` **hech qachon xato tashlamaydi** — tarix yozilmasa
  ham asosiy amal o'tadi. Modul boshqa domen modullariga bog'lanmaydi (xom SQL),
  shuning uchun `StudentsModule`/`PaymentsModule` uni `forwardRef`siz import qiladi.
- Takrorlar birlashtiriladi: jurnaldagi ko'chirish a'zolik oynasidagisini
  almashtiradi; to'xtatish/qaytish kuni yopilgan/ochilgan oynalar alohida
  chiqmaydi; ko'chirishdagi chek (`transferFromPaymentId`) to'lov emas,
  ko'chirish ichida `carriedOverAmount` bo'lib ko'rinadi.
- To'lov voqealari faqat `payments.view`, davomat faqat `attendance.view` bilan.
- Yangi amal tarixga tushishi kerak bo'lsa: avval uning izi mavjud jadvalda
  bormi — bor bo'lsa servisga o'quvchi qo'shiladi, yo'q bo'lsa `StudentEventType`
  ga tur qo'shib `studentEvents.log(...)` chaqiriladi (front enum ham).

### 6.5.2 Xodimni bloklash (`users.isActive`)

- Ishdan ketgan xodim **o'chirilmaydi, bloklanadi**: login rad etiladi, amaldagi
  token `JwtStrategy` da `UsersService.isActiveCached` (15 s kesh) orqali o'ladi.
- `DELETE /users/:id`: admin akkaunti o'chirilmaydi (ilgari boshqa admin o'chirilsa
  **butun tashkilot** CASCADE bilan o'chardi); oylik/komissiya/chek/guruh tarixi
  bor xodim — 400 ("bloklang"). CASCADE bu tarixni yo'qotardi.
- `GET /users/:id` endi tashkilot bilan chegaralangan.

**Ishdan bo'shatish** (2026-11-13, migratsiya `…074`): `users.dismissedAt` (DATE,
oxirgi ish kuni) + `dismissalReason` + `dismissedById`. Bloklashdan farqi —
vaqtincha emas: xodim **arxivga** o'tadi.
- `PUT /users/:id/dismiss` `{ dismissedAt?, reason? }` (`users.update`): `isActive=false`
  + sana (default bugun; kelajak yoki xodim qo'shilgan kundan oldin — 422).
  O'zini, admin va student akkauntini — 400. **O'qituvchining tugamagan guruhi
  bo'lsa — 400** (guruh nomlari bilan): avval guruh boshqa o'qituvchiga o'tkaziladi.
- `PUT /users/:id/reinstate` — qayta ishga olish (sana tozalanadi, blok ochiladi).
  Bo'shatilgan xodimni `PUT /:id/active` bilan ochib bo'lmaydi (400).
- Login: bo'shatilgan xodimga alohida 401 xabar. Token `isActiveCached` orqali o'ladi.
- `GET /users/employees` default — faqat ishlayotganlar; `archived=true` — arxiv.
  `GET /users/teachers` bo'shatilganlarni bermaydi; guruhga biriktirish — 422 `teacherId`.
- Oylik: bo'shatilgan OYdan keyingi oylarga `staff_salaries` qatori yaratilmaydi
  (shu oy qoladi — oxirgi oylik beriladi; oy o'rtasida proratsiya YO'Q, kerak bo'lsa
  admin jarima/mukofot bilan to'g'irlaydi).
- Xodim sahifasi (`GET /staff/:id/overview`) — uning arxivi: `user.dismissedAt/
  dismissalReason/isActive`; bo'shatilgan o'qituvchida `groups` — u dars o'tgan
  BARCHA guruhlar (tugaganlari va `group_teacher_periods` tarixidagilari ham).
- ⚠️ `mcp/setup-readonly.sql` ustun darajasida GRANT beradi — yangi ustunlar
  (`users.dismissed*`, `candidates.position/status/hiredUserId`) MCP'da ko'rinishi
  uchun skriptni qayta ishga tushiring.

### 6.6 Lead va referral

- `leads` — potentsial mijoz; `transferToStudent` uni o'quvchiga aylantiradi.
- `referrals` — taklif qilgan o'quvchiga 10% chegirma, 1 oy
  (`REFERRAL_DISCOUNT_PERCENT`, `REFERRAL_DISCOUNT_MONTHS`), chegirma davri sifatida yoziladi.

### 6.7 Davomat va dars sanalari

- Dars sanalari jadval + `[startDate..endDate]` dan hisoblanadi
  (`attendance/utils/lesson-dates.ts` → `computeLessonDates`).
- `AttendanceLessonOverride` — darsni bekor qilish yoki boshqa kunga ko'chirish.
  Jadval o'zgarganda kelajakdagi override'lar tozalanadi.
- **O'tgan kun davomati yopiq** (2026-11-24): `lessonDate < bugun` uchun `attendance.managePast`
  (hech bir presetda yo'q, default admin). Har o'zgarish `attendance_changes` ga yoziladi;
  guruh o'qituvchisidan boshqa odam (admin ham) belgilagani guruh va o'quvchi tarixida
  (`attendance_marked`) va jurnalda (`markedByOther`) ko'rinadi.
  `POST …/attendance/clear` — belgini olib tashlash (qoidalar bir xil; jurnalda `newStatus = 'cleared'`).
- Davomat statuslari: `present`, `absent`, `late`, `excused` (sababli — izoh majburiy).
- Davomat to'lov summasini o'zgartirmaydi (faqat `lessonsExcused` ma'lumoti).
- **Kelmaganlar ro'yxati** (qabulxona): `GET /attendance/absences`
  (`attendance.view`, `centerId` qabul qiladi) — barcha guruhlar bo'yicha `absent` /
  `excused` qatorlari, filtrlar (sana, guruh, o'qituvchi, tur, qo'ng'iroq
  qilingan/qilinmagan, ism/telefon), `absencesInRange`, `summary`.
  `PUT /attendance/absences/:id/follow-up` (`attendance.manage`) — qo'ng'iroq natijasi
  (`attendance.followUpNote/followedUpAt/followedUpById`). `AttendanceAbsencesService`.
  O'qituvchi faqat o'z guruhlarini ko'radi.

### 6.8 Xodim davomati (`staff-attendance`)

Jadval `staff_attendances`, kuniga bitta qator: `(userId, workDate)` unique.
"Keldim" **o'qituvchi va qabulxona** (`role = reception`) uchun yoqilgan
(`CHECK_IN_ROLES`). O'qituvchining kechikishi birinchi darsidan hisoblanadi;
qabulxonada smena jadvali yo'q — kechikish va "kelmagan kun" hisoblanmaydi,
faqat kelgan vaqt + GPS/Wi-Fi dalili. Boshqa xodimlar — smena jadvali bilan keyin.

**Asosiy tamoyil: hech narsa bloklanmaydi.** "Keldim" tugmasini yo'lda ham bosish
mumkin — shuning uchun tugmani ishonchli qilishga urinmaymiz, balki har yozuv
bilan **dalil** yig'amiz va uni `confidence` bilan belgilaymiz. Egaga qat'iy
to'siq emas, "shubhali yozuvlar" ro'yxati kerak.

| Signal | Kuchi | Izoh |
|---|---|---|
| `ipMatched` — markaz Wi-Fi'sining public IP'si (`centers.publicIp`) | kuchli | Bu tarmoqqa faqat bino ichidan ulanib bo'ladi |
| `geoMatched` — `centers.latitude/longitude` dan `checkInRadiusMeters` ichida | o'rta | Fake GPS bilan aldash mumkin |
| `confirmedAt` — qabulxona/admin tasdiqlagan | kuchli | Har doim `high` ga ko'taradi |

- `confidence`: ikkala langar mos → `high`; bittasi mos, ikkinchisi mos emas →
  `medium`; mos kelgani yo'q → `low`. Markaz umuman sozlanmagan bo'lsa `medium`
  (aybi xodimda emas) + `center_not_configured` bayrog'i.
- `shared_device` bayrog'i (bitta `deviceId` dan 60 kun ichida boshqa xodim ham
  kirgan) `high` ni `medium` ga tushiradi — bu eng real firibgarlik ssenariysi.
- **Kechikish:** `lateMinutes = checkInAt − o'sha kundagi birinchi dars vaqti`.
  Dars kunlari `computeLessonDates` + `AttendanceLessonOverride` (ko'chirilgan
  darslar) dan chiqadi; erta kelgan bo'lsa 0. Darsi yo'q kunda 0 va
  `no_lesson_today` bayrog'i.
- **Hisobot** (`GET /staff-attendance/report`): `expectedDays` (darsi bor kunlar),
  `attendedDays`, `missedDays`, `lateDays`, `totalLateMinutes`, `flaggedDays`.
  Kelajakdagi darslar "kelmagan" deb sanalmaydi — davr bugun bilan cheklanadi.
- `source`: `self` (o'zi bosgan) / `reception` / `manual` (admin qo'lda kiritgan —
  yashirilmaydi, hisobotda shunday ko'rinadi).
- Oylikdan ushlab qolish **hozircha yo'q** — bu keyingi task (jarimalar sahifasi
  + maosh berishda ushlab qolish maydoni).

**IP aniqlash:** `src/shared/utils/request-ip.ts` → `getClientIp(req)`.
Reverse proxy (nginx) ortida `x-forwarded-for` ni o'qish uchun **`TRUST_PROXY=true`**
env kerak; aks holda header mijoz tomonidan soxtalashtirilishi mumkin va shuning
uchun ataylab o'qilmaydi. `POST /centers/:id/capture-ip` ichki tarmoq IP'sini
saqlashni rad etadi.

**Brauzer talabi:** geolokatsiya faqat HTTPS'da (yoki `localhost` da) ishlaydi.

### 6.9 Xodim sahifasi va oylikdan ushlab qolish (`staff-salaries`)

**Xodim sahifasi** — `GET /staff/:userId/overview?forMonth=YYYY-MM`
(o'ziniki uchun `GET /staff/me/overview`). Bitta javobda: xodim ma'lumoti,
oyma-oy davomat (12 oy), shu oydagi kechikishlar, topshirilmagan pullar,
jarimalar va oylik holati. O'qituvchida `groups` ham — tugamagan guruhlari
(fan, xona, jadval, o'quvchilar soni); boshqa rollarda `[]`.
Boshqa xodimni ko'rish uchun `staffPerformance.view`
kerak; o'zini har kim ko'radi (`StaffOverviewService.assertCanView`).

**"Topshirilmagan pul"** — `payment_receipts` dagi `receivedById = xodim` va
`status IN (pending, rejected)` qatorlar. Rollar dinamik bo'lgani uchun
"kassir" degan rol yo'q: pulni **kim qabul qilgan bo'lsa** (o'qituvchi ham
bo'lishi mumkin), admin tasdiqlamaguncha pul o'shaning bo'ynida.
Davr bo'yicha cheklanmaydi — qarz yopilmaguncha ko'rinib turadi.

**Jarimalar** (`staff_deductions` + `staff_salary_deductions`):

| Jadval | Ma'no |
|---|---|
| `staff_deductions` | jarimaning o'zi: `amount`, `appliedAmount`, `reason` (majburiy), `sourceForMonth` |
| `staff_salary_deductions` | qaysi oy oyligidan qanchasi ushlangani (unique: salary+deduction) |
| `staff_salaries.deductionAmount` | shu oyda ushlangan yig'indi (denormalizatsiya) |

- **Tizim o'zi jarima solmaydi** — summani har doim admin yozadi. Kechikish va
  topshirilmagan pul faqat **asos** sifatida ko'rsatiladi.
- `netSalary = baseSalary − deductionAmount`; status `netSalary` ga qarab
  qo'yiladi (`applyStatus`). Jarima oylikni to'liq yeb qo'ysa (`netSalary = 0`)
  — beriladigan narsa qolmadi, status `paid`.
- **Jarima oylikdan katta bo'lishi mumkin:** o'sha oyda faqat sig'gani
  ushlanadi, qolgani ochiq qoladi va keyingi oyliklardan avtomatik ushlanadi
  (`applyOutstanding`, eski jarimadan boshlab FIFO).
- `applyOutstanding` **idempotent**: sig'im `baseSalary − applied − paid`, ya'ni
  allaqachon berilgan pul qaytarib olinmaydi. `findAll` har o'qishda chaqiradi.
- Jarimani o'chirish — ruxsat etilgan (xodim foydasiga), lekin oylik holati
  qayta hisoblanadi: `paid` oylikdan pastga tushsa status `unpaid/partial` ga qaytadi.
- `PUT /staff-salaries/pay/:id` ga `deduction: { amount, reason, type }` berish
  mumkin — avval jarima yoziladi, keyin qolgan summadan to'lov o'tadi.
  `amount: 0` yuborilsa faqat jarima yoziladi (to'lov tarixiga qator qo'shilmaydi).
- Ruxsatlar: `staffPerformance.view` (ko'rish), `payroll.deduct` (jarima yozish/o'chirish).

**Avans va mukofot** (2026-11-11, migratsiya `…073`):

| Nima | Qayerda | Ma'nosi |
|---|---|---|
| Avans | `staff_deductions.type = 'advance'` | Pul HOZIR beriladi; tanlangan oy (default joriy, keyingi oy ham mumkin) oyligidan ushlanadi, sig'masa keyingi oyliklardan — jarima bilan bir xil FIFO. Jarima emas |
| Mukofot | `staff_bonuses` | Tanlangan oy (kelajak emas) oyligiga qo'shiladi, oylik bilan beriladi |
| `staff_salaries.advanceAmount` | | `deductionAmount` ning avans qismi |
| `staff_salaries.bonusAmount` | | shu oy mukofotlari yig'indisi |

- Yagona formula — `staff-salaries/salary-math.ts`: `net = base + bonus − deduction`
  (qo'lga beriladigan), `fines = deduction − advance`, `earned = base + bonus − fines`,
  `capacity = base + bonus − deduction − paid`. Hamma joy shundan o'qiydi
  (oylik ro'yxati, xodim sahifasi, o'qituvchi daromadi sinxroni, o'qituvchi dashboardi).
- Statistika: oylik `amountDue` = earned, `amountPaid` = paid + avans (avans ham
  kassadan chiqqan), `remaining` = net − paid.
- `releaseExcess` — oylik kichraysa (mukofot bekor, hisoblangan oylik kamaydi)
  ortiqcha ushlanma eng oxirgi qo'llangandan boshlab qaytadi va yana "ochiq"
  bo'ladi. `findAll` har o'qishda `releaseExcess` → `applyOutstanding`.
- Endpointlar (`/staff`): `POST/DELETE advances`, `POST/DELETE bonuses`
  (`payroll.pay`), `GET :userId/bonuses` (`staffPerformance.view`). `POST deductions`
  avansni qabul qilmaydi, `DELETE deductions/:id` avansni o'chirmaydi (alohida ruxsat).
- Berib bo'lingan mukofotni bekor qilib bo'lmaydi (400).
- Javoblarda: `bonusAmount`, `advanceAmount`, `fineAmount`, `earnedAmount`,
  `deductionOutstanding` (faqat jarima), `advanceOutstanding`; overview'da `advances`,
  `bonuses`, `summary.advanceThisMonth/advanceOutstanding/bonusThisMonth`.

### 6.10 Ota-onalar uchun Telegram bot (`telegram`)

**Har bir tashkilotning o'z boti** (loyiha SaaS — markaz ota-onaga o'z nomi
bilan yozadi). Token env'da emas, `telegram_bot_settings.botToken` da:
markaz @BotFather'dan bot ochib, tokenini kabinetga kiritadi.

| Jadval | Ma'no |
|---|---|
| `telegram_link_tokens` | o'quvchining QR kalitiga mos tasodifiy token (har o'quvchiga bitta) |
| `telegram_parent_links` | chat ↔ o'quvchi ulanishi (+ `organizationId` nusxasi) |
| `telegram_bot_settings` | tashkilotning boti (token, username) va xabar kalitlari |

- **Token kiritiladi, username emas.** `PUT /telegram/bot-token` avval
  `getMe()` bilan tokenni tekshiradi va `botUsername` ni o'sha javobdan yozadi.
  Muvaffaqiyatli bo'lsa bot **darhol** ishga tushadi (`TelegramBotService
  .applyToken`), qayta deploy kerak emas. Token frontga hech qachon
  qaytarilmaydi — faqat `botConfigured` va niqob (`botTokenMasked`).
- Bitta token ikki tashkilotda bo'lolmaydi: partial unique index +
  servisda oldindan tekshiruv (aks holda Telegram 409 beradi va ikkala
  markazning ham boti tutilib qoladi).
- **QR ichida `studentId` YO'Q** — tasodifiy token turadi, aks holda begona
  odam `?start=123` yozib istalgan o'quvchiga ulanardi. Havola:
  `https://t.me/<bot>?start=<token>`. QR rasmi backendda (`qrcode`) PNG data
  URL bo'lib yasaladi, front faqat ko'rsatadi.
- **Tashkilot chegarasi:** `/start` da o'quvchining `center.organizationId`
  botning tashkiloti bilan solishtiriladi — A markazning QR kodi B markazning
  botiga ulanmaydi (foydalanuvchiga shunchaki "yaroqsiz QR" deyiladi).
  `/status` va `/stop` ham faqat shu tashkilot ichida ishlaydi.
- Ulanish uzilganda qator **o'chmaydi**: `isActive = false` (+ `blockedAt`
  botni bloklaganlar uchun). QR yangilansa (`.../regenerate`) eski QR o'ladi,
  lekin allaqachon ulanganlar uzilmaydi.
- **Xabar kalitlari** (default): `notifyPaymentReceived` ✅, qolgani ❌ —
  `notifyPaymentConfirmed`, `notifyAbsence`, `notifyDebt` (+ `debtReminderDay`,
  default 10). `isEnabled` — umumiy kalit.
- Chaqiruv nuqtalari: `submitReceipt` → `received`, `confirmReceipt` →
  `confirmed`, `rejectReceipt` → `rejected` (tuzatish xabari, faqat
  `notifyPaymentReceived` yoqilgan bo'lsa); `submitAttendance` → `absent/late`
  **status o'zgargan** o'quvchilar uchun; kunlik cron (09:00 Toshkent) → qarz.
- **Hech qachon xato tashlamaydi.** `TelegramNotifierService` ning barcha
  metodlari try/catch ichida, chaqiruvchilar `void ...catch(() => undefined)`
  bilan chaqiradi: bot yiqilsa ham to'lov/davomat oqimi to'xtamaydi.
- Modul **hech kimga bog'lanmaydi**, faqat repozitoriylarni o'qiydi —
  shuning uchun `PaymentsModule`/`AttendanceModule` uni `forwardRef`siz
  import qiladi.
- Bot buyruqlari: `/start <token>`, `/status` (ulangan o'quvchilar + qarz),
  `/stop`, `/help`. Til Telegram profilidan (`language_code`): `ru` → ruscha,
  qolganda o'zbekcha (`telegram.messages.ts`).
- Polling rejimi, har tashkilotga bitta instance. ⚠️ Bitta tokenli **ikkita
  server** (lokal + prod) bir vaqtda ishlasa Telegram 409 beradi — log'da
  `polling_error` bo'lib ko'rinadi, ilova yiqilmaydi.
- Ruxsat: QR ko'rish — `students.view`, QR yangilash/uzish — `students.update`,
  bot va sozlamalar — `telegram.settings`.

### 6.11 Tashkilot brendi (`organizations`)

Domen bitta (`talimplus`), lekin kabinet har bir markazning o'z nomi va
logotipini ko'rsatadi: `organizations.name` + `logoUrl` + `faviconUrl`.

- `GET /organizations/branding` — **ruxsatsiz** (har bir tizimga kirgan xodimga
  kerak: sidebar logosi va tab sarlavhasi shundan). `:id` qoidasidan **oldin**
  e'lon qilingan, aks holda `branding` id deb o'qilardi.
- `PUT /organizations/branding` — `organization.settings`.
- Rasm `data:image/...;base64,...` yoki `https://...` bo'lishi mumkin. Loyihada
  fayl yuklash infratuzilmasi (disk/S3/statik serving) **yo'q**, shuning uchun
  logo va favicon data URL bo'lib `text` ustunda saqlanadi — kichkina va kamdan
  kam o'zgaradi. Keyinchalik fayl saqlash qo'shilsa, shu ustunlarga havola
  yozish kifoya, o'qiydigan kod ikkalasini ham qabul qiladi.
- Cheklovlar: logo ≤ ~300 KB, favicon ≤ ~100 KB (DTO'da `MaxLength` bilan);
  bo'sh satr yuborilsa rasm olib tashlanadi.

### 6.12 Harakatlar jurnali (`audit-logs`, 2026-11-28)

`audit_logs` (migratsiya `…078`) — tashkilotda ma'lumotni o'zgartirgan **har bir**
so'rov: kim (`actorId`), qachon, bo'lim (`module`), amal (`action`: `action`=POST,
`update`=PUT/PATCH, `delete`, `login`, `logout`), route shabloni + haqiqiy URL,
Swagger `summary`, obyekt (`entityId` — `:id` yoki yaratilgan yozuv `id` si),
`params/query/body`, natija (`statusCode`, `success`, `errorMessage`), IP, qurilma, vaqt.

- Yozuvchi — global `AuditLogInterceptor` (`APP_INTERCEPTOR`, `AuditLogsModule`).
  Modullar hech narsa chaqirmaydi: yangi endpoint o'zi jurnalga tushadi.
- Guard'lardan keyin ishlaydi: 401/403 yozilmaydi; 422/400/500 — `success=false` bilan.
- Yozilmaydi: GET, `…preview…` yo'llari, `/group-schedule/conflicts`, `/auth/register`,
  `@SkipAudit()` qo'yilgan endpoint (hech narsa yozmaydigan yangi POST uchun shu qo'yiladi).
  Login `@Public()` — xodim javobdagi tokendan olinadi, login body umuman saqlanmaydi.
- `sanitizeForAudit`: kalit nomida `password/token/secret/passport/jshshir/pinfl` bo'lsa
  `[hidden]`, `data:` URL → `[file N KB]`, satr > 300, ro'yxat > 50, umumiy > 16 000 belgi qisqartiriladi.
- `record` kutilmaydi va **hech qachon xato tashlamaydi** (fire-and-forget).
- Bo'lim — route'ning birinchi bo'lagidan (`resolveAuditModule`); yangi controller
  prefiksi bo'lsa `SEGMENT_MODULE` ga va front `AuditModule` enum + i18n'ga qo'shiladi.
- O'qish: `GET /audit-logs` (filtrlar: sana, xodim, bo'lim, amal, natija, qidiruv),
  `GET /audit-logs/:id` (body bilan). Ruxsat `audit.view` (presetlarda yo'q — admin).
  Tashkilot bo'yicha, `centerId` filtri yo'q (`centerId` ustuni faqat ma'lumot).
- Tozalash cron'i yo'q — jadval o'sib boradi (indekslar `organizationId, createdAt`).

### 6.13 Davlat reestri (`registry`, 2026-11-29)

Reestrdagi o'quvchining oylik to'lovini davlat qoplaydi. Davlat tizimi bilan
integratsiya **yo'q** — o'quvchida belgi, davlat tushirgan pul har oy qo'lda.
Migratsiyalar `…079`, `…080` (belgi kun aniqligida, `payments.registryLessons`), `…081` (tasdiqlash so'rovlari).

| Jadval / ustun | Ma'no |
|---|---|
| `center_registry_periods (centerId, fromMonth, enabled)` + `centers.registryEnabled` | filial sozlamasi, oyga bog'langan (ustun — joriy nusxa) |
| `student_registry_periods (studentId, fromDate, isRegistry)` + `students.isRegistry` | o'quvchi belgisi tarixi, **kun** aniqligida (ustun — admin oxirgi kiritgani) |
| `payments.isRegistry` / `registryAmount` / `registryLessons` | shu oyning reestr darslari bormi, ular soni va o'qituvchi foizi olinadigan summa |
| `registry_state_payments (centerId, forMonth, amount, note)` | davlat shu oy filialga tushirgan pul |

- Dars kuni uchun qiymat — `fromDate <= kun` ga mos ENG OXIRGI qator; qator yo'q — reestr **yo'q**
  (`pickRegistryValue`). Dars reestrda = filial shu oy yoqilgan **va** belgi shu kun `true`
  (`registryDayChecker`). Filialning birinchi yozuvidan **oldingi** oylar yoqilgan hisoblanadi
  (`pickCenterValue`) — noyabrda yoqilgan filialda o'quvchini oktabrdan kiritish mumkin.
- **Hisob** (`computeMonthBilling`): reestr kunlaridagi darslar `registryLessons`,
  `registryAmount = guruh narxi (shu oy, group_fee_periods) × registryLessons / planned` (tekin davr
  ularga tegmaydi). Qolgan darslar uchun o'quvchi oddiy qoida bilan to'laydi (shaxsiy narx, foiz
  chegirma; summadagi chegirma — o'z darslari ulushida, proporsional). Butun oy reestrda —
  `amountDue = 0`, status `paid`.
- **Kelmagan dars uchun davlat pul bermaydi** (2026-12-31): reestr kunida davomat `absent` yoki `excused` bo'lsa
  dars `registryLessons` ga kirmaydi (`missedLessonDates`, ko'chirilgan dars asl sanasi bilan). O'quvchi ham bu
  dars uchun to'lamaydi; hammasi qoldirilgan oy ham `isRegistry = true` qoladi. Davomat saqlansa/o'chirilsa —
  `recalculateRegistryForAttendance`. Belgilanmagan dars hisoblanadi. Oddiy o'quvchilarga ta'siri yo'q.
- **O'qituvchi**: komissiya asosi = `amountPaid + registryAmount` (`sumPaidForGroupMonth`,
  `splitPaidForGroupMonth`). Pul tushishini kutmaydi — qator yaratilganda/qayta hisoblanganda
  daromad darhol qayta hisoblanadi. O'qituvchi almashgan oyda — darslar bo'yicha bo'linadi.
- **Reestr qatori "ochiq"**: `openPaymentsQuery` `status != paid OR isRegistry` — 0/0 paid bo'lsa ham
  qayta hisoblanadi (ulush darslar bilan o'zgaradi, belgi olinsa qarz paydo bo'ladi).
- **Belgi** (`PUT/POST /students` `isRegistry` + `registryFrom` YYYY-MM-DD, ruxsat `students.registry`,
  filial o'chiq — 422) — tanlangan **kundan** (berilmasa shu oyning 1-kunidan), o'tgan kun ham.
  Sana o'zi o'zgarsa ham yuboriladi. O'sha oydan beri pul to'langan oylar bo'lsa
  (`GET /students/:id/registry-check`, front so'raydi): `registryIncludePaid = true` — ular ham
  reestrga, to'langan pul ortiqcha bo'ladi (`creditAmount` → boshqa qarzlar / keyingi oylar); aks holda reestr
  oxirgi to'langan oydan **keyingi oydan** (`registry.deferred = true`). Olib tashlash — tanlangan
  kundan. Tanlangan kundan keyingi tarix bekor bo'ladi. O'sha oydan joriy oygacha qatorlar (PAID
  ham) force qayta hisoblanadi (`recalculateForRegistry`) — o'qituvchi ulushi **o'sha oy**
  daromadiga tushadi. O'quvchining BARCHA guruhlariga.
- **Tasdiqlash** (2026-11-29, migratsiya `…081`, `StudentRegistryRequestsService`): `registry.approve`
  (presetlarda yo'q — admin) siz xodim qo'ygan/olgan belgi darhol yozilmaydi — `student_registry_requests`
  (`pending`; bir o'quvchiga bitta, yangisi eskisini `cancelled` qiladi). Javobda `registryRequest`, belgi o'zgarmaydi.
  `GET /registry/requests[?status]`, `/count`, `POST /registry/requests/:id/approve {includePaidMonths?}` (berilmasa —
  so'rovchining javobi; avval `UPDATE … WHERE status='pending'` bilan "olinadi", xato bo'lsa `pending` ga qaytadi,
  filial o'chiq — 422), `/reject {reason?}`. Tasdiqlovchining o'zi o'zgartirsa — darhol yoziladi va kutilayotgan
  so'rov `cancelled`. Ssenariy (lokal, API): reception so'rovi → belgi yo'q, admin ro'yxatida `paidMonths`;
  rad etish (ikkinchi marta — 400); qayta so'rov ikki marta → bitta pending; tasdiqlash → Ssenariy 2 natijasi bilan
  bir xil; filial o'chiq — 422 va so'rov pending qoldi.
- **Filial sozlamasi** (`PUT /registry/settings`, `registry.manage`): SHU OYDAN. O'chirilsa reestr
  o'quvchilari shu oydan oddiy to'lovga, o'tgan oylar tegilmaydi, **belgilar saqlanadi**; qayta
  yoqilsa ular yana reestrda (shu oy pul olinganlar — keyingi oydan). Front `flaggedStudents > 0`
  da ogohlantiradi.
- **Sahifa** (`GET /registry/months|month`, `registry.view`, `centerId` ⊕): o'qituvchiga berilgan =
  `registryAmount × ulush × shu oy foizi` (`teacherFractionsForRows`); foyda = davlat puli −
  o'qituvchilarga berilgan (`null` — kiritilmagan). `PUT /registry/state-payments` (`registry.manage`)
  — `amount: null` o'chiradi, kelajak oy — 422.
- Batafsil oylikda (`StaffSalaryDetailsService`) guruh qatorida `registry` — shundan davlat qismi.
- Ssenariy (lokal, API orqali, 2026-11-29): filial o'chiqda belgi — 422; yoqish; belgi → qator
  0/0 paid, `registryAmount` 400 000; o'qituvchi daromadi (370 000 + 400 000 + 100 000 naqd) × 50%
  = 435 000; shu oy chek bor o'quvchi — keyingi oydan; davlat puli 900 000 → foyda 380 000; kelajak
  oy — 422; o'chirish → qatorlar qarz bilan, belgi saqlandi; qayta yoqish → yana reestr; belgini
  olish → shu oydan qarz.
- Ssenariy 2 (2026-11-29, kun aniqligi): oktabr to'langan (370 000, 13 dars) o'quvchi 15-oktabrdan
  "ha" bilan → oktabr 6 dars o'zi 170 769 + 7 dars reestr 199 230.77, ortiqcha 199 230.77; noyabr
  to'liq reestr; o'qituvchi oktabr (170 769 + 199 231) × 50% = 185 000 (ikki marta emas). 1-oktabrdan
  olib tashlash → ortiqcha pul qarzni qayta yopdi. "Yo'q" bilan → oktabr oddiy, reestr 1-noyabrdan.

## 7. Migratsiyalar

- Konfiguratsiya: `db/data-source.ts` (`synchronize: false` — **har doim migratsiya yoziladi**).
- Fayl: `db/migrations/<timestamp>-<Name>.ts`, timestamp ketma-ket (`1760000000043-...`).
- Uslub: xom SQL + `IF NOT EXISTS` / `DROP CONSTRAINT IF EXISTS` (idempotent), `down()` bor.
- Ma'lumot ko'chirish (backfill) ham shu yerda — mavjud yozuvlar yangi jadvalga moslanadi.
- **Claude MCP (faqat o'qish, `mcp/`)**: yangi jadval qo'shilsa `mcp/setup-readonly.sql` ni
  qayta ishga tushiring (yangi jadval avtomatik ochilmaydi). Yangi **sirli** ustun (token,
  parol, hujjat raqami) bo'lsa — avval uni o'sha fayldagi `hidden_columns` ga qo'shing.
- Entity'lar `dist/**/*.entity.js` orqali avtomatik topiladi — `app.module` ga qo'shish shart emas,
  lekin `TypeOrmModule.forFeature([...])` kerakli modulda yoziladi.

## 8. Konvensiyalar

- Izohlar **o'zbekcha** (biznes qoidalari uchun), kod inglizcha.
- Sana: har doim `@/shared/utils/dayjs` dan `dayjs` (utc + timezone plagin ulangan).
  **Avval parse, keyin `.tz()`** — teskarisi dayjs'da noto'g'ri natija beradi.
  `date` ustunlariga **string** (`YYYY-MM-DD`) yoziladi — timezone siljishining oldini oladi.
- Postgres `numeric` → JS'ga **string** bo'lib keladi: doim `Number(x ?? 0)`.
- Oy kaliti har joyda `YYYY-MM-01`; SQL'da `TO_CHAR(col,'YYYY-MM-01')` bilan solishtiriladi
  (pg drayveri `date` ni JS `Date` qilib qaytaradi — to'g'ridan-to'g'ri string bilan solishtirmang).
- Yangi endpoint → Swagger dekoratorlari (`@ApiOperation`, `@ApiResponse`, `@ApiQuery`) majburiy.
- Modullararo halqa (`groups ↔ payments`) `forwardRef` bilan; uchinchi joyga kerak bo'lgan
  servis alohida kichik modulga chiqariladi (namuna: `group-fee.module.ts`).
- O'zgarishdan keyin: `npm run build` (yoki `npm run lint`).

## 9. Ma'lum muammolar (tegmasangiz ham bilib turing)

- **Ochiq biznes savollari (2026-09-27 auditidan):** doimiy chegirma **summada**
  masalalari 2026-09-27 da hal qilindi (yuqorida). Proratsiya tiyinli summalar
  beradi (`round2`).
- **Ssenariy testlari** (jest ishlamagani uchun) nusxa bazada API orqali yuritilgan:
  74 holat (bayram, foiz tarixi, summadagi chegirma, qo'shimcha guruh, ko'chirish, A→B→A, jadval 3→5, to'xtatish/qaytish,
  kutilayotgan chek, parallel tasdiqlash, o'qituvchi almashuvi, pauza, shaxsiy narx,
  chegirma). Kod o'zgarsa shu holatlarni qayta tekshiring.

- **Testlar:** jest `moduleNameMapper` (`@/`) 2026-11-30 da qo'shildi. Sof funksiya testlari
  ishlaydi (`npx jest src/modules/payments/payment-recalc.util.spec.ts`); Nest'ning eski
  avtogeneratsiya qilingan "should be defined" suite'lari DI tufayli hamon yiqiladi.
- **Lint'da 9 ta eski xato** bor (ishlatilmagan o'zgaruvchilar, `dayjs.ts` dagi `require`).
  Yangi kod ular sonini oshirmasligi kerak.
- `attendance.controller.spec.ts` mavjud bo'lmagan faylni import qiladi.
- `lessons`, `student-history` modullari bo'sh.
- `FEATURES-NOW.md`, `FEATURES-LATER.md`, `BUGFIX-TRACKER.md` — reja/tracker fayllari,
  yangi ish qilinganda belgilab qo'yiladi.
