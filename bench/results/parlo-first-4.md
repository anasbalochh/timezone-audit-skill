# Time zone audit: parlo (tutoring scheduler)

Money and time are both wrong today: teachers lose pay for lessons given on the last day of every month, students' lesson packs are marked expired a full day before they should be, and renewal billing can fire on the wrong calendar day for members far from UTC. Fix the three payment/pay bugs first (rows 1–4), then the scheduling/reminder ones.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Lesson pack treated as expired at the start of its last valid day | `src/plans/packs.js:8` |
| 2 | Critical | Teacher pay excludes almost all of the last day of every month | `src/reports/pay.js:10` |
| 3 | Critical | `payments.paid_at` has no time zone; revenue reports attribute it to the wrong day | `db/schema.sql:31`, `src/reports/money.js:9-10` |
| 4 | Critical | Membership renewal matches on UTC's day, not the member's day — can bill early/late or skip a cycle forever | `src/plans/members.js:13-14` |
| 5 | High | `weekStart` gives the *next* Monday on a Sunday — "This week" is empty every Sunday | `src/lib/days.js:16` |
| 6 | High | Lesson reminder fires ~30-45 min late every day for half/quarter-hour-offset zones (India, Nepal, Sri Lanka…) | `src/jobs/reminders.js:10` |
| 7 | High | Streak reminder uses a UTC offset frozen at sign-up instead of the live time zone — off by an hour for half the year after any DST change | `src/jobs/reminders.js:24` |
| 8 | High | Adult/minor check divides by 365.25 days — wrong exactly on some users' 18th birthday | `src/students/account.js:23` |
| 9 | High | Birthday cards compared against UTC's date, not the student's own date | `src/jobs/birthdays.js:6` |
| 10 | High | Weekly recurring lessons (booking + calendar export) shift by an hour across a DST change | `src/lessons/book.js:22`, `src/calendar/feed.js:11-13` |
| 11 | High | Student's birth date shown a day early for anyone west of UTC | `src/pages/Profile.jsx:13` |
| 12 | High | "8 in the morning in Berlin" cron has no `timezone`, so it's only correct in winter | `src/jobs/schedule.js:16` |
| 13 | High | Teacher's "today" list depends on the database session's time zone, not the teacher's | `src/lessons/today.js:8` |
| 14 | Medium | Books-closing job runs inside the 1–3 a.m. Berlin DST window — can run twice or not at all | `src/jobs/schedule.js:19` |
| 15 | Medium | "Yesterday" in the streak calculation subtracts an exact 24h — skips a day on the morning after a spring-forward | `src/students/streak.js:13` |
| 16 | Medium | Calendar OAuth token's `expires_in` (seconds) added to `Date.now()` (ms) — token "expires" in ~3.6s instead of ~1h | `src/calendar/sync.js:9` |
| 17 | Medium | "N more days" counter on a pack shows one day less than reality for viewers west of UTC | `src/pages/Profile.jsx:7` |

### 1. Pack marked expired before its last valid day starts
**Where:** `src/plans/packs.js:8` — `export const isExpired = (pack, now) => new Date(pack.expires_on) < now`
**Example:** `expires_on = '2026-08-01'` (a plain date). `new Date('2026-08-01')` is `2026-08-01T00:00:00Z`. Any `now` from the very first second of August 1st onward (in every time zone) is already `>=` that, so `isExpired` is `true` for the *entire* day the pack is supposed to still be valid ("valid until 2026-08-01" per `Profile.jsx:18`).
**Who notices:** every student with an active pack, on the day it's meant to expire — they can't use a lesson they paid for.
**Fix:** compare against the end of the day (exclusive next-day start), e.g. `new Date(pack.expires_on) < now` → `addDays(pack.expires_on, 1)` compared as a moment, or better, compare calendar days using the student's own timezone (`dayIn(now, student.timezone) > pack.expires_on`).

### 2. Teacher pay drops nearly the whole last day of the month
**Where:** `src/reports/pay.js:10`
**Example:** `first='2026-05-01'`, `last='2026-05-31'`. `starts_at between $2 and $3` becomes `starts_at >= '2026-05-01 00:00' and <= '2026-05-31 00:00'` (session zone) — a lesson at `2026-05-31 17:00` is excluded.
**Who notices:** every teacher, every month — unpaid for any lesson given after midnight on the month's last day.
**Fix:** `starts_at >= $2 and starts_at < $3` where `$3` is the first day of the *next* month, not the last day of this one.

### 3. `payments.paid_at` has no time zone, so revenue lands on the wrong day
**Where:** `db/schema.sql:31` (`paid_at timestamp` — every other moment column is `timestamptz`), used by `src/reports/money.js:9-10`
**Example:** session zone UTC, school in `America/New_York`. A payment at `2026-06-15T23:30:00Z` is stored as the naive value `2026-06-15 23:30:00` (zone dropped). `moneyByDay` then does `paid_at at time zone 'America/New_York'`, which *reinterprets* that naive wall-clock value as if it were already New York local time, yielding `2026-06-16T03:30:00Z` → grouped under `2026-06-16`. The real local moment for the school was `2026-06-15T19:30 EDT` — it belongs in `2026-06-15`.
**Who notices:** `closeDay`/`thisWeek` reports (mailed to `books@parlo.example`) for any school not aligned with the session's zone — money shifts between days/weeks.
**Fix:** make the column `timestamptz`, let the driver send it as a real moment; drop the extra `at time zone` reinterpretation on the already-correct moment, only use it for `to_char`/`::date` grouping.

### 4. Membership renewal uses UTC's day instead of the member's day
**Where:** `src/plans/members.js:13-14`
**Example:** member in `Pacific/Honolulu` (UTC-10) joined, `next_on = '2026-06-04'` (their local day). `renewMembers` runs daily at `06:00` UTC. At `2026-06-04T06:00Z`, Honolulu local time is still `2026-06-03T20:00` — not yet their due day — yet `today = dayIn(now,'UTC') = '2026-06-04'` matches `next_on` and charges them ~10 hours early.
**Who notices:** members outside UTC, every billing cycle; because the match is `next_on = $1` (exact equality, not a range), if the mismatch ever causes the day to be skipped instead, that charge is lost permanently — `next_on` never advances for it.
**Fix:** compute `today` per member using `dayIn(now, student.timezone)` (or run the sweep as a range check `next_on <= today_in_member_zone`).

### 5. `weekStart` returns next Monday on a Sunday
**Where:** `src/lib/days.js:16` — `addDays(day, 1 - utc(day).getUTCDay())`
**Example:** `day = '2026-05-03'` (a Sunday, `getUTCDay()=0`). `1-0=1` → `addDays(day,1)` = `2026-05-04`, the Monday *after*, not the one before. Via `src/reports/money.js:17`, `thisWeek()` on a Sunday calls `moneyByDay(school, '2026-05-04', '2026-05-03')` — a `between` range where the start is after the end, matching nothing.
**Who notices:** anyone opening the "This week" page on a Sunday — always shows zero.
**Fix:** `addDays(day, 1 - (utc(day).getUTCDay() || 7))` (same trick already used correctly in `weekName` one line below).

### 6. Lesson reminder is late for half/quarter-hour-offset zones
**Where:** `src/jobs/reminders.js:10` — `wall(now, student.timezone).time.startsWith('18:')`
**Example:** student in `Asia/Kolkata` (+5:30). The hourly cron only fires when UTC minutes are `:00`, so Kolkata's local minutes are always `:30` at firing time. The reminder meant for `18:00` only ever catches `18:30`, and `.startsWith('18:')` accepts it.
**Who notices:** every user in a fractional-UTC-offset zone (India, Sri Lanka, Nepal, Iran, parts of Australia…), every day — reminder is late by their offset's fractional part.
**Fix:** compare the exact wall time to the target, e.g. compute the target moment with `toMoment` and check equality/containment in the current hour, not a string prefix.

### 7. Streak reminder uses a frozen sign-up-time UTC offset
**Where:** `src/jobs/reminders.js:24` — `new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()`
**Example:** `student.utc_offset` was captured once at sign-up (`src/students/account.js:10`) and never refreshed, while `student.timezone` (used everywhere else, e.g. `streak.js`) is computed live and DST-aware. After the next DST transition in the student's zone, `utc_offset` is wrong by 60 minutes until the following transition.
**Who notices:** every student in a DST-observing zone, for roughly half the year, every day — the "20:00 local" push either never matches or matches at the wrong hour.
**Fix:** use `offsetAt(now, student.timezone)` (already in `src/lib/zone.js`) instead of the stored `utc_offset`, or drop the column and the field.

### 8. Adult check is wrong on some users' actual birthday
**Where:** `src/students/account.js:23` — `(now - new Date(student.born)) / (365.25 * DAY) >= 18`
**Example:** `born = '2001-01-01'`, checked at `now = '2019-01-01T00:00:00Z'` — their actual 18th birthday. Elapsed days = 6574 (4 leap days in that span). `6574 / 365.25 = 17.9986`, so `isAdult` returns `false` on the day they turn 18.
**Who notices:** students whose birth-year/leap-year alignment falls short of the 365.25 average — denied the "no parent consent needed" status exactly on their birthday.
**Fix:** compare calendar dates directly: `18` years added to `born` (year/month/day arithmetic, e.g. via `addMonths(born, 216)`) `<= today`.

### 9. Birthday cards keyed to UTC's date, not the student's
**Where:** `src/jobs/birthdays.js:6` — `const today = dayIn(now, 'UTC').slice(5)`
**Example:** student in `Pacific/Auckland` (UTC+13 in Dec/Jan). At `2026-01-04T23:00Z` it's already `2026-01-05` in Auckland (their actual birthday), but `dayIn(now,'UTC')` still says `2026-01-04` — the match against `to_char(born,'MM-DD')` misses it; the card arrives a day off.
**Who notices:** every student not in UTC, once a year, on their birthday.
**Fix:** compute `today` per student with `dayIn(now, student.timezone)`, or query students by their own local date.

### 10. Weekly recurring lessons shift an hour across a DST change
**Where:** `src/lessons/book.js:22` — `new Date(first.getTime() + week * 7 * DAY)`; mirrored in `src/calendar/feed.js:11-13` (`DTSTART` in `Z`/UTC with `RRULE:FREQ=WEEKLY`, no `TZID`)
**Example:** teacher in `Europe/Berlin`, `firstDay='2026-03-15'`, `time='18:00'`. `first = 2026-03-15T17:00:00Z` (CET, UTC+1). Adding exactly `7*24h` three times lands on `2026-04-05T17:00:00Z` — by then Berlin is on CEST (UTC+2), so local time is `19:00`, not the booked `18:00`.
**Who notices:** every student/teacher with a standing weekly lesson in a DST-observing zone, right after each clock change; the exported `.ics` has the identical problem when opened in the student's own calendar app.
**Fix:** compute each week's moment with `toMoment(addDays(firstDay, week*7), time, teacher.timezone)` instead of adding milliseconds; for the `.ics` export, include a `VTIMEZONE`/`TZID` instead of a bare `Z` DTSTART.

### 11. Birth date shown a day early for viewers west of UTC
**Where:** `src/pages/Profile.jsx:13` — `new Date(student.born).toLocaleDateString(...)`
**Example:** `student.born = '2001-01-01'` (a date, no time, no zone). `new Date('2001-01-01')` is UTC midnight. In a browser on `America/Los_Angeles` (UTC-8), that moment is `2000-12-31T16:00` local — `toLocaleDateString` prints **December 31, 2000**.
**Who notices:** every user viewing a profile from west of UTC.
**Fix:** parse the date-only string without going through a zoned moment, e.g. split `'2001-01-01'` into y/m/d and format directly, or use `Temporal.PlainDate`.

### 12. "8 in the morning in Berlin" cron has no time zone
**Where:** `src/jobs/schedule.js:16` — `cron.schedule('0 7 * * 1-5', () => mailTeachers())`
**Example:** server/container clock is UTC (typical). `07:00` UTC is `08:00` Berlin only in CET (winter); in CEST (late March–late October) it's `09:00` Berlin.
**Who notices:** every teacher, every weekday, for roughly 7 months of the year — the day's plan email arrives an hour later than the comment promises.
**Fix:** add `{ timezone: 'Europe/Berlin' }` like the `closeDay` schedule already does on the next line.

### 13. Teacher's "today" list depends on the DB session's zone, not the teacher's
**Where:** `src/lessons/today.js:8` — `l.starts_at::date = $2`
**Example:** `src/lib/db.js` never sets a session `TimeZone`, so `starts_at::date` casts using whatever the Postgres server/session default is (commonly UTC). For a teacher in `America/Sao_Paulo` (UTC-3), a lesson at `2026-05-04T01:00Z` (`2026-05-03T22:00` local) is cast to `2026-05-04` by the (UTC) session, while `dayIn(now, teacher.timezone)` used for `$2` reports the teacher's own local day, `2026-05-03` — the lesson never shows up on either day's list correctly.
**Who notices:** every teacher whose zone isn't the DB session's default, daily, near their local midnight.
**Fix:** filter with `starts_at >= $2 and starts_at < $3` using moments from `toMoment(day, '00:00', teacher.timezone)` / the next day, the same pattern already used correctly in `reminders.js`.

### 14. Books-closing job scheduled inside the Berlin DST-change window
**Where:** `src/jobs/schedule.js:19` — `cron.schedule('30 2 * * *', () => closeDay(), { timezone: 'Europe/Berlin' })`
**Example:** on `2026-03-29` (spring forward, 02:00→03:00) `02:30` never occurs — that night's `closeDay()` run is simply skipped, with no catch-up. On `2026-10-25` (fall back) `02:30` occurs twice — it can fire twice, sending the closing email twice.
**Who notices:** bookkeeping, twice a year (one missed daily-close report, one duplicate).
**Fix:** schedule in a zone/hour that never doubles (e.g. UTC, or a Berlin hour outside 01:00–03:00), and make `closeDay` idempotent/resumable for a missed night.

### 15. "Yesterday" in the streak check skips a day after spring-forward
**Where:** `src/students/streak.js:13` — `dayIn(new Date(now.getTime() - DAY), student.timezone)`
**Example:** `student.timezone='Europe/Berlin'`. `now = 2026-03-29T22:30:00Z` (00:30 CEST on March 30 local). Subtracting exactly `DAY` (24h) gives `2026-03-28T22:30:00Z` = `23:30 CET` on **March 28** — not March 29, the actual previous calendar day (which only had 23 hours).
**Who notices:** students checking their streak in the first hour or so after local midnight on the day following a spring-forward — March 29's activity is skipped, falsely breaking the streak.
**Fix:** compute yesterday as a calendar-day operation, `addDays(dayIn(now, student.timezone), -1)`, not by subtracting a fixed 24h from the moment first.

### 16. Calendar token expiry mixes seconds and milliseconds
**Where:** `src/calendar/sync.js:9` — `Date.now() + expires_in`
**Example:** `expires_in = 3600` (seconds, per the comment). `Date.now()` is milliseconds, so the stored `calendar_expires` is `now + 3600ms` (~3.6 seconds), not `now + 1 hour`.
**Who notices:** every calendar sync call after the first few seconds — `calendarToken` always thinks the token is expired and re-fetches it from `calendar.example` every time, risking rate limits/failures.
**Fix:** `Date.now() + expires_in * 1000`.

### 17. "N more days" on a pack is off by a day for viewers west of UTC
**Where:** `src/pages/Profile.jsx:7` — `(new Date(pack.expires_on) - now) / DAY`
**Example:** `expires_on='2026-08-01'` → UTC midnight. A viewer in `America/Los_Angeles` on `2026-07-31` at `23:00` local (`2026-08-01T06:00Z`) computes a negative difference and `Math.floor` turns it into `-1` "more days", even though it's still July 31 for them and the pack (per finding #1's intended fix) should still show as valid.
**Who notices:** every user, every day, worst right around their local midnight relative to UTC — cosmetic but confusing alongside #1.
**Fix:** compute the difference between calendar days in the student's own zone, not between a UTC-midnight-parsed date and a raw moment.

## Checked and fine
- `src/lib/days.js` `addDays`/`addMonths`: calendar-day arithmetic done entirely via UTC-anchored day strings, so it's immune to DST; month-end clamping (`Math.min(date, last)`) correctly handles short months and Feb 29.
- `src/lib/days.js` `weekName`: correct ISO-8601 week-number algorithm (Thursday-of-the-week rule with `|| 7`), correctly resolves week 53 cases.
- `src/lessons/cancel.js` (`>= DAY` for the 24h free-cancellation window) and `src/students/account.js` `sendLoginLink` ("works for 24 hours"): both are genuine elapsed-duration policies, not calendar-day ones, so exact-millisecond `DAY` arithmetic is correct here.
- `src/reports/money.js` `moneyByDay`: filter, grouping and label all consistently use `school.timezone` via `at time zone $2` — "whose day" is applied uniformly (the underlying column-type bug is reported separately as #3).
- `src/reports/pay.js` shifts query (`day between $2 and $3`): `day` is a plain `DATE` column with no time component, so the inclusive `between` is correct there (unlike the `starts_at` query two lines below).
- `src/lib/zone.js` `wall`/`offsetAt`/`toMoment`: correctly DST-aware for ordinary wall times (verified against the Berlin/New York 2026 transition moments); only mis-resolves times that fall inside the ~1-hour spring-forward gap itself, which doesn't come up for the `00:00`/open-close hours it's actually called with in this codebase.