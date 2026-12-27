# Time zone audit: parlo

The app mixes two kinds of dates (an exact moment vs. a plain calendar day) almost everywhere a date crosses a boundary — a server cron, a database column, a browser render — and nearly every place that does, breaks for someone outside UTC+0. Fix the pack-expiry and payment-report bugs first: one silently cuts off service students paid for, the other silently misreports money.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Lesson packs expire a full day early | `src/plans/packs.js:8` |
| 2 | Critical | Revenue is booked to the wrong day for every non‑UTC school | `db/schema.sql:31`, `src/reports/money.js:7-11` |
| 3 | Critical | Members can be charged up to a day before their due date | `src/plans/members.js:13-14` |
| 4 | Critical | Monthly billing day permanently drifts after a short month | `src/lib/days.js:9-13` |
| 5 | Critical | Birth dates shown one day early for the Americas | `src/pages/Profile.jsx:13` |
| 6 | High | Weekly recurring lessons shift an hour at each DST change | `src/lessons/book.js:19-24` |
| 7 | High | Streak push reminder fires at the wrong hour for half the year | `src/jobs/reminders.js:22-25` |
| 8 | High | "Today's lessons" can miss or misplace lessons near midnight | `src/lessons/today.js:6-11` |
| 9 | High | Teacher pay excludes almost all lessons on the 28th‑31st of each month | `src/reports/pay.js:9-10` |
| 10 | High | "This week" revenue report returns nothing every Sunday | `src/lib/days.js:16`, `src/reports/money.js:17` |
| 11 | Medium | ISO week label wrong at year boundaries | `src/lib/days.js:19-23` |
| 12 | Medium | Calendar OAuth token treated as expired after ~4 seconds | `src/calendar/sync.js:9` |
| 13 | Medium | 18+ check is off by up to a day around the real birthday | `src/students/account.js:23` |
| 14 | Low | Booking a non‑existent wall‑clock time silently lands on a different hour | `src/lib/zone.js:22-24` |
| 15 | Low | "Days left" counter on the pack page is off by up to a day | `src/pages/Profile.jsx:7` |
| 16 | Low | `mailTeachers` cron drifts an hour from its stated time in summer | `src/jobs/schedule.js:16` |
| 17 | Low | Birthday cards are keyed to one global UTC day, not the student's | `src/jobs/birthdays.js:6` |

### 1. Packs expire at the start of their last valid day, not the end
**Where:** `src/plans/packs.js:8`
```js
export const isExpired = (pack, now = new Date()) => new Date(pack.expires_on) < now
```
**Example:** `expires_on = '2026-06-30'`. `new Date('2026-06-30')` is `2026-06-30T00:00:00Z`. At `2026-06-30T08:00:00Z` — still June 30 everywhere, the day the pack is supposed to be valid "until" — `isExpired` already returns `true`. The pack loses essentially its entire last day, for every student, every pack.
**Who notices:** every student with a pack, once a month, when their lessons stop being usable (`useLesson` in the same file) a day before "expires_on" says they should.
**Fix:** compare against the end of that day (ideally in the student's own time zone, consistent with how `expires_on` is produced in `src/plans/packs.js:6` via `dayIn(now, student.timezone)`):
```js
export const isExpired = (pack, now = new Date()) => now >= toMoment(addDays(pack.expires_on, 1), '00:00', pack.timezone)
```

### 2. Payments are booked to the wrong calendar day in revenue reports
**Where:** `db/schema.sql:31` (`paid_at timestamp not null default now()` — every other instant column in the schema is `timestamptz`), read in `src/reports/money.js:7-11`.
**Example:** A payment happens at the real instant `2026-06-15T02:30:00Z`. Because the column has no time zone, Postgres stores the session's wall-clock reading of that instant with the zone stripped (`'2026-06-15 02:30:00'`). `moneyByDay` then does `paid_at at time zone 'America/New_York'`, which — for a value with *no* zone — means "treat this clock reading as if it already were America/New_York local time." That turns the stored value into `2026-06-15T06:30:00Z`, reported as day `2026-06-15`. The correct day, converting the real instant to the school's zone, is `2026-06-14` (22:30 EDT the evening before). Every payment near a school's local midnight lands on the wrong day, and the whole week/day total is wrong.
**Who notices:** every school outside UTC, every day, in `thisWeek` (used by `/staff/week`) and in the nightly `closeDay` book-closing mail.
**Fix:** change the column to `timestamptz` (a migration + backfill using the server's zone at write time, since that's effectively what's stored today), then drop the `AT TIME ZONE` reinterpretation and just do `to_char(paid_at at time zone $2, 'YYYY-MM-DD')` — which already works correctly for genuine `timestamptz` input.

### 3. Members can be charged before their renewal date, permanently, if west of UTC
**Where:** `src/plans/members.js:7` (`join`, day computed via `dayIn(now, student.timezone)`) vs. `src/plans/members.js:13` (`renewMembers`, day computed via `dayIn(now, 'UTC')`).
**Example:** A student in `Pacific/Honolulu` (UTC‑10) joins at local `2026-01-15T20:00`, i.e. `2026-01-16T06:00Z`. `join()` records `next_on = '2026-02-15'` (their local day). `renewMembers` runs once a day and fires when `dayIn(now, 'UTC') === '2026-02-15'`, i.e. around `2026-02-15T06:00Z` — which is still `2026-02-14T20:00` in Honolulu. The student is charged while it's still the 14th on their own clock, every month, forever.
**Who notices:** every member in a timezone west of UTC (most of the Americas and the Pacific), every billing cycle.
**Fix:** compare in the same zone the date was created in — either store `next_on` as UTC-anchored from the start, or check `dayIn(now, member timezone)` in the job (join a `students` row to get `timezone` in the `renewMembers` query).

### 4. Monthly billing day drifts downward forever after a short month
**Where:** `src/lib/days.js:9-13`
```js
export function addMonths(day, count) {
  const [year, month, date] = day.split('-').map(Number)
  const last = new Date(Date.UTC(year, month + count, 0)).getUTCDate()
  return text(new Date(Date.UTC(year, month - 1 + count, Math.min(date, last))))
}
```
called repeatedly in `src/plans/members.js:17`: `addMonths(member.next_on, 1)`.
**Example:** A member joins on `2026-01-31`. `addMonths('2026-01-31', 1) = '2026-02-28'` (correct clamp). Next cycle: `addMonths('2026-02-28', 1)`. Because the input is already `28`, and March has 31 days (`min(28, 31) = 28`), the result is `'2026-03-28'`, not `'2026-03-31'`. Every month after that stays locked to the 28th. The member is told they renew "on the 31st" but actually drifts to, and stays on, the 28th forever.
**Who notices:** any member who joins on the 29th, 30th or 31st of a month, every month from the first February onward.
**Fix:** always recompute from the original join day, not the rolling `next_on`: `addMonths(member.joined_on, monthsSinceJoin + 1)`.

### 5. Birth dates render one day early for everyone in the Americas
**Where:** `src/pages/Profile.jsx:13`
```jsx
<dd>{new Date(student.born).toLocaleDateString(student.locale, { day: 'numeric', month: 'long', year: 'numeric' })}</dd>
```
**Example:** `student.born = '2008-05-04'`. `new Date('2008-05-04')` is `2008-05-04T00:00:00Z`. `toLocaleDateString` with no `timeZone` option renders in the *browser's* local zone. For any browser in a negative-UTC-offset zone (all of North/South America, e.g. `America/New_York`, UTC‑4/‑5), that instant falls on `2008-05-03` locally — the page always shows "3 May" instead of "4 May".
**Who notices:** every student (or parent) in the Americas, every time they view the profile page — including the field used to gate parental consent (see #13).
**Fix:** format the parts directly without going through a `Date`/local-zone conversion, e.g. parse `'2008-05-04'` into `{year, month, day}` and format with a library that treats it as a plain date, or pass `timeZone: 'UTC'` explicitly to `toLocaleDateString`.

### 6. Weekly recurring lessons shift by an hour across a DST change
**Where:** `src/lessons/book.js:19-24`
```js
export async function bookWeekly(teacher, studentId, firstDay, time, weeks) {
  const first = toMoment(firstDay, time, teacher.timezone)
  for (let week = 0; week < weeks; week++) {
    await query('insert into lessons (teacher_id, student_id, starts_at) values ($1, $2, $3)', [teacher.id, studentId, new Date(first.getTime() + week * 7 * DAY)])
  }
}
```
**Example:** Teacher in `Europe/Berlin`, `firstDay='2026-03-01'`, `time='18:00'`. `first = toMoment(...) = 2026-03-01T17:00:00Z` (CET, UTC+1). Week 4 is `2026-03-29` — the day Berlin springs forward at 01:00 UTC. Adding `4*7*DAY` in raw milliseconds gives `2026-03-29T17:00:00Z`, which in Berlin (now CEST, UTC+2) is **19:00**, not the booked **18:00**. Every lesson from that week on is an hour later than what was booked, with no record of the shift.
**Who notices:** every teacher/student pair with a weekly series spanning a DST change (twice a year, for essentially every ongoing series).
**Fix:** recompute each occurrence from the wall clock, not from elapsed milliseconds: `toMoment(addDays(firstDay, week * 7), time, teacher.timezone)`.

### 7. Streak reminder fires at the wrong hour for half the year
**Where:** `src/jobs/reminders.js:22-25`
```js
const hour = new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()
if (hour !== 20) continue
```
`student.utc_offset` is a plain number captured once at sign-up (`src/students/account.js:9-11`, `body.offset` from the browser) and never updated, unlike `remindOfLessons` right above it in the same file, which correctly uses `wall(now, student.timezone)`.
**Example:** A student signs up in `Europe/London` in January (`utc_offset = 0`). In July, London is on BST (UTC+1), but the stored offset is still `0`. The job computes `hour` using the stale `+0`, so it fires at 19:00 local instead of 20:00 — for every DST-observing user, for the half of the year their current offset differs from the one captured at sign-up.
**Who notices:** anyone with a push token in a DST-observing zone, for months at a stretch.
**Fix:** use the same pattern as `remindOfLessons`: `wall(now, student.timezone).time.startsWith('20:')`, and drop `utc_offset` entirely.

### 8. "Today's lessons" can miss lessons near midnight
**Where:** `src/lessons/today.js:6-11`
```js
`select ... where l.teacher_id = $1 and l.starts_at::date = $2 ...`,
[teacher.id, dayIn(now, teacher.timezone)],
```
**Example:** `dayIn(now, teacher.timezone)` computes "today" correctly in the teacher's own zone, e.g. `'2026-01-14'` for a teacher in `America/New_York` at `2026-01-15T02:00:00Z`. But `l.starts_at::date` casts the `timestamptz` column using whatever time zone the Postgres *session* happens to be in — never set anywhere in this project (`src/lib/db.js`, `package.json` — no `TimeZone`/`TZ` configuration found). If that session default is UTC (the common Docker/Postgres default) rather than `America/New_York`, a lesson at `2026-01-15T02:00:00Z` (`2026-01-14T21:00` in New York) casts to `'2026-01-15'` in SQL but `'2026-01-14'` in the app — it's silently dropped from "today," and from the `mailTeachers` daily digest that calls this same function.
**Who notices:** teachers whose zone differs from the database's session zone, near midnight, every day.
**Fix:** compare the instant range instead of casting: `starts_at >= $2 and starts_at < $3` with `$2/$3` built via `toMoment(day, '00:00', teacher.timezone)` and the next day — the same technique already used correctly in `src/lessons/book.js:9-10` and `src/jobs/reminders.js:12-13`.

### 9. Teacher pay drops almost all lessons on the last day of the month
**Where:** `src/reports/pay.js:7-10`
```js
const first = `${month}-01`
const last = addDays(addMonths(first, 1), -1)
// ...
'select ... from lessons where teacher_id = $1 and cancelled_at is null and starts_at between $2 and $3'
```
**Example:** `month='2026-05'` → `first='2026-05-01'`, `last='2026-05-31'`. `starts_at` is a `timestamptz`; Postgres casts the bare date `'2026-05-31'` to midnight. So the `between` range is really `2026-05-01T00:00:00` to `2026-05-31T00:00:00` — a lesson at `2026-05-31T14:00` (clearly in May) is excluded, and it's also excluded from June's query (`first='2026-06-01'`). It's lost from pay for both months.
**Who notices:** every teacher, every month, for lessons given on the month's last day — fewer worked minutes than actually taught, so underpaid.
**Fix:** make the upper bound exclusive and one day later: `starts_at >= $2 and starts_at < $3` with `$3 = addDays(last, 1)` (or just `$3 = ${month === 12 pattern} first of next month`).

### 10. "This week" revenue report is empty every Sunday
**Where:** `src/lib/days.js:16`
```js
export const weekStart = (day) => addDays(day, 1 - utc(day).getUTCDay())
```
used in `src/reports/money.js:17`: `moneyByDay(school, weekStart(today), today)`.
**Example:** `today = '2026-01-04'` (a Sunday — `Jan 1 2026` is a Thursday). `utc(day).getUTCDay() = 0`. `weekStart` returns `addDays(day, 1) = '2026-01-05'` — **next** Monday, not the Monday 6 days earlier (`'2025-12-29'`, the actual start of that week). `moneyByDay` is then called with `from='2026-01-05'` and `to='2026-01-04'` — `from` after `to` — so the SQL `between $3 and $4` is never satisfiable and the page shows zero revenue.
**Who notices:** every school, every Sunday, on the `/staff/week` page.
**Fix:** `addDays(day, 1 - (utc(day).getUTCDay() || 7))`, matching the correct ISO-weekday handling already used correctly next door in `weekName` (`src/lib/days.js:20`).

## Checked and fine
- `src/lessons/cancel.js` — the 24-hour free-cancellation window correctly uses a real elapsed-time span (`DAY` in ms) between two moments, not a calendar-day boundary.
- `src/lib/days.js: addDays/daysBetween` — pure UTC-anchored arithmetic, immune to local DST.
- `src/lib/zone.js: wall/offsetAt` — the day/time extraction via `Intl.DateTimeFormat` with an explicit `timeZone` is correct for ordinary (non-transition) moments.
- `src/lessons/book.js: freeSlots` — each day's open/close window is freshly derived via `toMoment`, so no drift within a single day.
- `src/jobs/reminders.js: remindOfLessons` — correctly derives "tomorrow" per-student via `toMoment`/`dayIn` rather than raw millisecond math, and the hourly-cron-vs-`startsWith('HH:')` check tolerates half-hour-offset zones (e.g. India) correctly.
- `src/jobs/schedule.js: closeDay` cron — explicitly passes `{ timezone: 'Europe/Berlin' }`, so it (unlike `mailTeachers`) doesn't drift with DST; and because `paid_at`'s *day* (once fixed per #2) is always derived per-school at call time, running the job at a fixed real instant doesn't by itself produce a wrong "yesterday."
- `src/calendar/feed.js` — all-day `DTSTART;VALUE=DATE`/`DTEND;VALUE=DATE` events correctly omit time/zone, appropriate for day-only holiday ranges.
- `src/lib/db.js` — deliberately keeps `date` columns as plain text (`pg.types.setTypeParser(1082, ...)`) instead of letting `pg` turn them into zone-shifted `Date` objects — good practice, though `src/pages/Profile.jsx` and `src/students/account.js` then undo that protection by wrapping the text in `new Date(...)` themselves (see #5, #13).
- `src/session.js` — login-link expiry (`expires_at > now()`) is a real `timestamptz` compared server-side; no zone ambiguity.