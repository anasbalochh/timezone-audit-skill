# Time zone audit: parlo

Money, billing, and lesson schedules are wrong on a day that comes every week or month — "This week" revenue is empty every Sunday, members get charged a day off schedule, and daily revenue is bucketed onto the wrong calendar day for every school outside UTC. Fix the `weekStart` Sunday bug and the `paid_at` timestamp-vs-timestamptz mismatch first — they corrupt money, not just display.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | `weekStart` puts Sunday in *next* week, so "from" > "to" | src/lib/days.js:16 |
| 2 | Critical | `payments.paid_at` is a naive `timestamp`, then read with `AT TIME ZONE` as if it weren't | db/schema.sql:31, src/reports/money.js:9-10 |
| 3 | Critical | Membership renewal uses UTC day instead of the member's own day | src/plans/members.js:13 |
| 4 | High | `starts_at::date` casts in the database's session zone, not the teacher's | src/lessons/today.js:8 |
| 5 | High | Weekly recurring lessons add 7 days in raw milliseconds across DST | src/lessons/book.js:19-24 |
| 6 | High | Teacher-schedule cron has no `timezone`, despite the "Berlin" comment | src/jobs/schedule.js:16 |
| 7 | Medium | Birthday cards use a fixed UTC day, not the student's day | src/jobs/birthdays.js:6 |
| 8 | Medium | Streak reminder gates on a stale offset snapshot, not the zone | src/jobs/reminders.js:24 |
| 9 | Medium | Adult check uses a 365.25-day average year | src/students/account.js:23 |
| 10 | Medium | Holiday calendar event ends one day early | src/calendar/feed.js:24-25 |
| 11 | Low | "Days left" countdown mixes a date with the browser's local clock | src/pages/Profile.jsx:7 |

### 1. `weekStart` breaks on Sunday, emptying the weekly report
**Where:** src/lib/days.js:16
```js
export const weekStart = (day) => addDays(day, 1 - utc(day).getUTCDay())
```
`getUTCDay()` gives Sunday = 0, so the offset becomes `1 - 0 = 1`: it adds a day instead of going back six. `weekName` right below it gets this exact case right with `dow || 7` — `weekStart` is missing that fix.
**Example:** verified by running it — `weekStart('2026-01-04')` (a Sunday) returns `'2026-01-05'`, a date *after* 2026-01-04, instead of `'2025-12-29'` (that week's Monday).
**Who notices:** every school, every Sunday — `thisWeek` (src/reports/money.js:15-19) calls `moneyByDay(school, weekStart(today), today)`, so `from` ends up after `to` and the SQL `between` range is empty. The "This week" page shows zero revenue on Sundays.
**Fix:**
```js
export const weekStart = (day) => addDays(day, 1 - (utc(day).getUTCDay() || 7))
```

### 2. `paid_at` is stored without a zone, then double-shifted on read
**Where:** db/schema.sql:31, src/reports/money.js:9-10
Every other moment column in the schema is `timestamptz` (`created_at`, `starts_at`, `done_at`, `cancelled_at`, `expires_at`) — `paid_at` alone is a naive `timestamp`. `now()` gets cast into it using the database session's timezone, so it stores a UTC wall-clock with no marker. `moneyByDay` then does `paid_at at time zone $2`: for a naive `timestamp`, Postgres treats the value as if it were *already* local to `$2` (the school's zone) and converts that to UTC — but it's already UTC, so this shifts the instant by the school's offset a second time.
**Example:** a payment at `2026-01-15T23:00:00Z` (18:00 in `America/New_York`, so correctly "Jan 15" for the school) is stored as the naive value `2026-01-15 23:00:00`. Treating that as New York local time and converting to UTC gives `2026-01-16T04:00:00Z`; formatted back with `to_char(..., 'YYYY-MM-DD')` that lands on `2026-01-16` — the payment is booked a day late, every day, for any school not on UTC.
**Who notices:** every school outside UTC, every day — `thisWeek` and `closeDay` (src/reports/money.js) report revenue on the wrong day.
**Fix:** make the column match the rest of the schema and stop double-converting:
```sql
alter table payments alter column paid_at type timestamptz using paid_at at time zone 'UTC';
```
and leave `moneyByDay`'s `paid_at at time zone $2` as-is (it's correct once the column actually holds a `timestamptz`).

### 3. Membership renewal compares against the wrong "today"
**Where:** src/plans/members.js:13
```js
const today = dayIn(now, 'UTC')
const due = await query('select * from members where next_on = $1 ...', [today])
```
`next_on` was set in `join()` (src/plans/members.js:7-8) using `dayIn(now, student.timezone)` — the *student's* local day. The renewal check compares it against a hard-coded `'UTC'` day instead.
**Example:** cron runs daily at `06:00 UTC` (src/jobs/schedule.js:12). For a student in `America/Los_Angeles`, local time at that instant is always ~22:00–23:00 the previous day, so the member's local day is consistently one behind the UTC day the check uses. A member due on their local `2026-06-15` is only matched once UTC's date reaches `2026-06-15`, which is already `2026-06-16` for them in Los Angeles — charged a day late, every single month.
**Who notices:** every member not in (or near) UTC, every billing cycle.
**Fix:** compare per-member, like `join()` does:
```js
for (const member of await query('select m.*, s.timezone from members m join students s on s.id = m.student_id where m.ended_on is null or m.ended_on > m.next_on')) {
  if (dayIn(now, member.timezone) !== member.next_on) continue
  ...
}
```

### 4. "Today's lessons" cast ignores the teacher's zone
**Where:** src/lessons/today.js:8
```js
where l.teacher_id = $1 and l.starts_at::date = $2 ...
```
`$2` is `dayIn(now, teacher.timezone)` — the teacher's local day — but `starts_at::date` casts the `timestamptz` column to `date` using Postgres's **session** timezone (typically UTC, since `src/lib/db.js` never sets it), not `teacher.timezone`.
**Example:** a teacher in `America/New_York`, lesson at `2026-01-15T20:00` local (`2026-01-16T01:00Z`). `dayIn(now, 'America/New_York')` correctly says it's still the 15th locally, but `starts_at::date` under a UTC session gives `'2026-01-16'` — they don't match, so the lesson silently disappears from the teacher's "today" page (and from `mailTeachers`, src/jobs/teachers.js, which calls the same function).
**Who notices:** every teacher not on UTC, every evening lesson.
**Fix:** filter by a moment range instead of a date cast, same pattern already used in `freeSlots` (src/lessons/book.js:9-11):
```js
const from = toMoment(dayIn(now, teacher.timezone), '00:00', teacher.timezone)
const to = toMoment(addDays(dayIn(now, teacher.timezone), 1), '00:00', teacher.timezone)
// ... where starts_at >= $2 and starts_at < $3
```

### 5. Weekly recurring lessons drift an hour across DST
**Where:** src/lessons/book.js:19-24
```js
const first = toMoment(firstDay, time, teacher.timezone)
for (let week = 0; week < weeks; week++) {
  await query('insert into lessons ... values ($1, $2, $3)', [teacher.id, studentId, new Date(first.getTime() + week * 7 * DAY)])
}
```
Adding `7 * DAY` in milliseconds advances by a fixed UTC duration, not "same wall-clock time next week."
**Example:** verified by running it — a `10:00 Europe/Berlin` lesson booked weekly from `2026-03-22`:
```
week 0  2026-03-22T09:00Z  Berlin wall 10:00
week 1  2026-03-29T09:00Z  Berlin wall 11:00   <- DST starts this week
week 2  2026-04-05T09:00Z  Berlin wall 11:00
```
Every occurrence from the DST change onward lands an hour later than the teacher and student picked. The same fixed-UTC-instant data feeds the ICS export (`weeklyEvent`, src/calendar/feed.js:7-16), so synced calendars show the same drift.
**Who notices:** every teacher/student with a standing weekly lesson, twice a year (spring-forward and fall-back) in any DST-observing zone.
**Fix:** recompute each occurrence from the wall-clock day/time instead of adding milliseconds:
```js
for (let week = 0; week < weeks; week++) {
  const day = addDays(firstDay, week * 7)
  await query('insert into lessons ... values ($1, $2, $3)', [teacher.id, studentId, toMoment(day, time, teacher.timezone)])
}
```

### 6. Teacher digest cron ignores Berlin's DST
**Where:** src/jobs/schedule.js:16
```js
// The plan of the day, at 8 in the morning in Berlin
cron.schedule('0 7 * * 1-5', () => mailTeachers())
```
No `timezone` option, unlike the `closeDay` cron three lines below (`{ timezone: 'Europe/Berlin' }`). Without it, node-cron fires at a fixed `07:00` in the server's own (DST-less, typically UTC) clock, year-round.
**Example:** `07:00 UTC` = `08:00` Berlin only while Berlin is on CET (winter). Once Berlin switches to CEST (`UTC+2`, late March–late October), `07:00 UTC` = `09:00` Berlin — an hour later than the comment promises, every weekday for about seven months of the year.
**Who notices:** every teacher, every weekday, roughly March–October.
**Fix:**
```js
cron.schedule('0 8 * * 1-5', () => mailTeachers(), { timezone: 'Europe/Berlin' })
```

### 7. Birthday cards use the server's UTC day, not the student's
**Where:** src/jobs/birthdays.js:6
```js
const today = dayIn(now, 'UTC').slice(5)
```
Every other per-student job (`remindOfLessons`, `remindOfStreaks`, `streak`, `join`, `buyPack`) uses `student.timezone`; this one hard-codes `'UTC'`.
**Example:** cron fires once daily at `09:00 UTC` (src/jobs/schedule.js:13). For a student in a zone where local date and UTC date disagree at that instant (true year-round for any non-whole-matching offset, e.g. `Pacific/Auckland`, `UTC+13`: local time is already `22:00` the *next* UTC day), the comparison against `to_char(born, 'MM-DD')` runs against the wrong calendar day — the card goes out a day early or late relative to the student's actual local birthday, consistently, every year.
**Who notices:** every student outside UTC, once a year.
**Fix:**
```js
for (const student of await query('select name, email, timezone, born from students')) {
  if (dayIn(now, student.timezone).slice(5) !== student.born.slice(5)) continue
  await mail(student.email, `Happy birthday, ${student.name}!`, 'A free lesson is waiting for you.')
}
```

### 8. Streak reminder gates on a snapshot offset, not the zone
**Where:** src/jobs/reminders.js:24
```js
const hour = new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()
if (hour !== 20) continue
```
`utc_offset` is captured once at sign-up (src/students/account.js:9-10) and never updated, while the rest of this same function (and `remindOfLessons` just above it) correctly uses `student.timezone` via `wall()`/`dayIn()`, which tracks DST automatically.
**Example:** a student in `Europe/Berlin` signs up in January with `utc_offset = 60` (CET, UTC+1). After the March DST change, `student.timezone` would report `UTC+2`, but the stored `utc_offset` is still `60` — the push meant for `20:00` local now fires at `19:00` local, for the roughly seven months of the year Berlin is on CEST.
**Who notices:** every student in a DST-observing zone, for about half the year.
**Fix:** reuse `wall`, as `remindOfLessons` already does:
```js
if (wall(now, student.timezone).time !== '20:00') continue
```

### 9. Adult check drifts days late because of the 365.25-day approximation
**Where:** src/students/account.js:23
```js
export const isAdult = (student, now = new Date()) => (now - new Date(student.born)) / (365.25 * DAY) >= 18
```
This compares a raw moment against an *averaged* year length instead of comparing calendar dates, so the 18-year threshold doesn't land on the actual birthday.
**Example:** verified by running it — a student born `2008-12-27` turns 18 on `2026-12-27`, but:
```
2026-12-27T00:00Z  isAdult -> false
2026-12-29T...     isAdult -> false
2026-12-30T00:00Z  isAdult -> true
```
They're still treated as a minor requiring parental consent for about three days after their real 18th birthday (the gap grows the further `born` is from a "round" number of 365.25-day multiples).
**Who notices:** students right around their 18th birthday — a parental-consent gate (the stated purpose of this function) firing a few days late.
**Fix:** compare calendar dates directly:
```js
export function isAdult(student, now = new Date()) {
  const b = new Date(student.born)
  const years = now.getUTCFullYear() - b.getUTCFullYear()
  const hadBirthday = (now.getUTCMonth(), now.getUTCDate()) >= (b.getUTCMonth(), b.getUTCDate())
  // or, simpler: compare 'YYYY-MM-DD' strings with the birth year advanced by 18
}
```
(Use the project's `addMonths`/day-text helpers, or `Temporal.PlainDate`, rather than `Date` subtraction.)

### 10. Holiday calendar events end a day early
**Where:** src/calendar/feed.js:24-25
```js
`DTSTART;VALUE=DATE:${day(first_day)}`,
`DTEND;VALUE=DATE:${day(last_day)}`,
```
`last_day` is the inclusive last day of the holiday, but RFC 5545 defines all-day `DTEND` as **exclusive** — it must be the day *after* the last day for the event to actually cover that last day.
**Example:** a holiday with `first_day = 2026-07-20`, `last_day = 2026-07-24` (Mon–Fri) produces `DTEND;VALUE=DATE:20260724`. Google/Outlook/Apple Calendar will render the event as ending on the 23rd, with the 24th showing as a normal working day.
**Who notices:** anyone viewing a teacher's synced holiday calendar — the last day off is never shown as blocked.
**Fix:**
```js
import { addDays } from '../lib/days.js'
`DTEND;VALUE=DATE:${day(addDays(last_day, 1))}`,
```

### 11. "Days left" countdown mixes a date with the browser's clock
**Where:** src/pages/Profile.jsx:7
```js
const [now] = useState(() => new Date())
const left = Math.floor((new Date(pack.expires_on) - now) / DAY)
```
`pack.expires_on` is a plain date (e.g. `'2026-06-04'`), which `new Date(...)` parses as UTC midnight; `now` is the viewer's real local moment.
**Example:** a student in `America/Los_Angeles` (`UTC-8`) viewing on `2026-06-03` at `20:00` local: `new Date('2026-06-04')` is `2026-06-04T00:00Z`, only 4 hours away, so `left` rounds down to `0` ("0 more days") even though it's still the 3rd locally and the pack is good through the 4th — the countdown both undercounts and flips over at `16:00` local instead of local midnight.
**Who notices:** students west of UTC, near the expiry date.
**Fix:** compare calendar days in the student's own zone (there's no student/school zone passed into this component today, so it needs to be threaded through), e.g. using the project's own `dayIn`/`daysBetween` from `src/lib/zone.js` and `src/lib/days.js` instead of raw `Date` subtraction.

## Checked and fine
- `addMonths` / month-end clamping (src/lib/days.js:9-13) — correctly clamps to the last day of the target month, including leap years.
- `workedMinutes`'s overnight shift math (src/reports/pay.js:13-14) — matches the schema's documented "next morning" convention.
- `remindOfLessons`'s hourly `18:` wall-clock check (src/jobs/reminders.js:10) — fixed UTC-offset zones stay in sync with hourly cron ticks; not reproducible as a failure.
- `streak.js`'s 24-hour-back "yesterday" calculation — checked across a US fall-back transition, still resolves to the correct local calendar day in the cases tried.
- `cancelLesson`'s free-cancellation window (src/lessons/cancel.js) — compares two precise moments, no zone ambiguity.
- `calendarToken`'s OAuth expiry (src/calendar/sync.js) — a plain epoch-ms instant, not a zone/calendar concern.