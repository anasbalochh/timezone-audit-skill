# Time zone audit: parlo (language-lesson scheduling app)

The app juggles three real time zones per booking (student, teacher, school) plus a UTC server, and in most places that use one zone consistently it's handled with a proper `wall()`/`toMoment()` helper — but roughly a third of the date/time code falls back to the server's UTC day, a fixed signup-time offset, or raw millisecond math, which breaks on Sundays, DST-change days, month-end, year-end, and for anyone not near UTC. Fix first: the `payments` timestamp column + money report (wrong every day), the Sunday bug in `weekStart` (wrong every week), the reminder email that always shows server time, and the calendar-token seconds/milliseconds mixup (breaks calendar sync almost immediately).

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | `paid_at` is `timestamp` (no zone) but read with `AT TIME ZONE`, double-shifting every payment | db/schema.sql:31, src/reports/money.js:9-10 |
| 2 | Critical | "This week" report: `weekStart` on a Sunday returns next Monday, not the Monday just ended | src/lib/days.js:16 |
| 3 | Critical | Lesson reminder email shows the time in the server's zone, not the student's | src/jobs/reminders.js:16 |
| 4 | Critical | Calendar token expiry: seconds from OAuth added to `Date.now()` as if they were milliseconds | src/calendar/sync.js:9 |
| 5 | Critical | Membership renewal matches on UTC "today" with `=`, so a missed run skips billing forever | src/plans/members.js:13-14 |
| 6 | Critical | Weekly recurring lessons booked with a fixed `+7×24h` offset, drifting an hour across DST | src/lessons/book.js:19-23 |
| 7 | High | Birthday cards keyed to UTC day instead of the student's own day | src/jobs/birthdays.js:6 |
| 8 | High | "Today's lessons" casts `starts_at::date` in the DB session's zone, not the teacher's | src/lessons/today.js:8 |
| 9 | High | Pay report's `BETWEEN first AND last` excludes almost all of the last day's lessons | src/reports/pay.js:9-10 |
| 10 | High | A pack's expiry day is compared as UTC midnight, expiring packs hours early west of UTC | src/plans/packs.js:8, src/pages/Profile.jsx:7 |
| 11 | High | Adult/minor check divides by 365.25 days on a UTC-midnight birth date | src/students/account.js:23 |
| 12 | High | Membership renewal counts from the *last* `next_on`, so a day-31 join permanently drifts to day 28 | src/plans/members.js:17 |
| 13 | High | Streak push reminder uses a fixed `utc_offset` captured at signup, ignoring DST | src/jobs/reminders.js:22-25 |
| 14 | High | Teacher "plan of the day" cron is UTC-only but promised as "8am Berlin" | src/jobs/schedule.js:16 |
| 15 | High | Profile page shows the birth date a day early for browsers west of UTC | src/pages/Profile.jsx:13 |
| 16 | High | Weekly-lesson `.ics` export uses `RRULE` off a UTC `Z` timestamp, drifting across DST in the student's calendar app | src/calendar/feed.js:9-13 |
| 17 | Medium | Overnight shift pay always assumes a 24-hour day | src/reports/pay.js:13-14 |
| 18 | Medium | `toMoment` silently resolves a non-existent wall time to an hour earlier, no warning | src/lib/zone.js:21-25 |
| 19 | Medium | Daily-close cron runs at 2:30am Berlin — skipped or doubled on DST-change nights | src/jobs/schedule.js:19 |
| 20 | Medium | ISO week label uses the day's year, not the week's year, around New Year | src/lib/days.js:19-22 |
| 21 | Medium | Holiday `.ics` event's `DTEND` isn't exclusive, so the last day is shown as unavailable instead of off | src/calendar/feed.js:25 |

### 1. Payments report double-shifts every transaction
**Where:** db/schema.sql:31 (`paid_at timestamp`, the only moment column not `timestamptz`), src/reports/money.js:9-10
**Example:** `paid_at` is stored naive (whatever `now()` resolved to at insert time). `AT TIME ZONE $2` on a naive `timestamp` *assumes the naive value is already local wall time in that zone* and converts it to UTC — the opposite of what a `timestamptz` column does. Every school not in UTC gets its daily/weekly revenue bucketed into the wrong day (or double-shifted by the zone offset).
**Who notices:** every school owner looking at `thisWeek`/`closeDay`, every day.
**Fix:** `alter table payments alter column paid_at type timestamptz` (check what zone the existing rows were actually written in before backfilling — they may already be ambiguous).

### 2. "This week" is wrong every Sunday
**Where:** src/lib/days.js:16
**Example:** `weekStart('2026-11-01')` (a Sunday) returns `'2026-11-02'` — tomorrow, not the Monday that just ended (`'2026-10-26'`). Confirmed by running it.
**Who notices:** any school checking `thisWeek` on a Sunday — the report's date range is backwards, so the SQL `BETWEEN` returns nothing and the total shows €0.
**Fix:** `export const weekStart = (day) => addDays(day, 1 - (utc(day).getUTCDay() || 7))` — the same `||7` trick already used correctly in `weekName`.

### 3. Lesson reminder shows the wrong time to almost everyone
**Where:** src/jobs/reminders.js:16
**Example:** `starts_at.toLocaleString(student.locale, {...})` has no `timeZone`, so it renders in the server's zone (typically UTC). A 18:00 Madrid lesson is emailed as "20:00" (or whatever UTC says).
**Who notices:** every student not in the server's zone, every single reminder email — could cause missed lessons.
**Fix:** add `timeZone: student.timezone` to the `toLocaleString` options (the same file already has `student.timezone` in scope via `wall()`).

### 4. Calendar sync token is almost always treated as expired
**Where:** src/calendar/sync.js:9
**Example:** `expires_in` from the OAuth response is in **seconds** (comment literally says `3600`), but `Date.now() + expires_in` adds it as **milliseconds** — the token is considered expired ~3.6 seconds after being refreshed, not 3600 seconds.
**Who notices:** every calendar sync after the first few seconds — re-fetches a token on nearly every call, likely hitting the provider's rate limit.
**Fix:** `Date.now() + expires_in * 1000`.

### 5. A missed renewal is a billing cycle lost forever
**Where:** src/plans/members.js:13-14
**Example:** `today = dayIn(now, 'UTC')`, then `where next_on = $1` (exact match). If the cron doesn't run that exact UTC day (deploy, crash), the member's `next_on` stays in the past and never matches `today` again — they're silently never charged again.
**Who notices:** the business, eventually, when revenue doesn't match active members.
**Fix:** `where next_on <= $1` (catch up missed runs; `charge()` already has an idempotency key so it's safe), and compute `today` per member's own `school.timezone`/`student.timezone`, not hardcoded UTC.

### 6. Weekly lessons drift an hour after a clock change
**Where:** src/lessons/book.js:19-23
**Example:** booked for 19:00 Europe/Berlin on 2026-03-22 (before the Mar 29 spring-forward). Verified: week 0 is correctly 19:00 Berlin, but week 1 and week 2 (computed as `first + 7×24h` in real ms) land on **20:00 Berlin** — permanently shifted.
**Who notices:** every student/teacher with a recurring weekly booking that spans a DST change, with no warning in the system.
**Fix:** recompute each week's moment from the wall clock, not from elapsed ms: `toMoment(addDays(firstDay, week * 7), time, teacher.timezone)`.

### 7. Birthday cards sent on the wrong calendar day
**Where:** src/jobs/birthdays.js:6
**Example:** `dayIn(now, 'UTC').slice(5)` — "today" is always UTC's day, never the student's own. For a student in e.g. `Pacific/Auckland`, the job (run once at 9am UTC) checks a UTC day that's already tomorrow locally, or still yesterday for someone in `America/Los_Angeles`.
**Who notices:** students far from UTC — wrong-day birthday email, once a year, every year.
**Fix:** loop per student like `remindOfLessons` does, comparing `dayIn(now, student.timezone).slice(5)` to their `born` month-day.

### 8. "Today's lessons" page depends on the DB session's zone, not the teacher's
**Where:** src/lessons/today.js:8
**Example:** `l.starts_at::date = $2` casts a `timestamptz` to `date` using Postgres's *session* `TimeZone` setting (unset here — defaults to the server's, often UTC), while `$2` is computed in `teacher.timezone`. A lesson at 23:30 in the teacher's zone (already tomorrow in UTC) or 00:30 (still "yesterday" in UTC) won't match.
**Who notices:** teachers whose zone differs from the DB session zone, near midnight.
**Fix:** `(l.starts_at at time zone $3)::date = $2` passing `teacher.timezone` explicitly (same pattern already used correctly in `money.js`).

### 9. Teacher pay excludes most of the last day of the month
**Where:** src/reports/pay.js:9-10
**Example:** for May 2026, `last = addDays(addMonths('2026-05-01',1),-1) = '2026-05-31'`. `starts_at BETWEEN '2026-05-01' AND '2026-05-31'` treats the upper bound as midnight — a lesson on May 31 at 10:00 is excluded.
**Who notices:** every teacher, every month, underpaid for the last day worked.
**Fix:** half-open range: `starts_at >= $2 and starts_at < $3` where `$3 = addMonths(first, 1)` (first of next month).

### 10. Lesson packs expire hours early for students west of UTC
**Where:** src/plans/packs.js:8, src/pages/Profile.jsx:7
**Example:** `expires_on = '2026-08-04'` (a plain day, computed via the student's own zone at purchase time). `isExpired` does `new Date('2026-08-04') < now` — that's UTC midnight. For a New York student (UTC-4 in August), the pack is already "expired" from 20:00 on Aug 3 local time — 4 hours before their own Aug 4 even starts. Same bug drives the "days left" counter on the profile page.
**Who notices:** every student not east of UTC, at every pack boundary — loses paid-for access early.
**Fix:** compare calendar days, not moments: `dayIn(now, student.timezone) > pack.expires_on` (plain string compare works since both are `YYYY-MM-DD`).

### 11. Adult/minor check is off by up to a day, and drifts with 365.25
**Where:** src/students/account.js:23
**Example:** `(now - new Date(student.born)) / (365.25*DAY) >= 18` — `student.born` parsed as UTC midnight (wrong local day for most zones, same class of bug as #10), and age-by-365.25-days is inherently imprecise around the actual birthday.
**Who notices:** students near their 18th birthday — a legal/consent gate that can flip a day early or late depending on the viewer's zone.
**Fix:** compare `dayIn(now, student.timezone)` to `student.born` using year/month/day components directly, not a division.

### 12. Membership billing day permanently drifts to the 28th
**Where:** src/plans/members.js:17
**Example:** confirmed by running it: a member joining 2026-01-31 gets `next_on = 2026-02-28` (expected clamp). The *next* renewal does `addMonths('2026-02-28', 1) = '2026-03-28'` — not `'2026-03-31'`. Every month after that stays on the 28th forever.
**Who notices:** every member who joined on the 29th, 30th, or 31st of a month — billed on the wrong day forever after the first short month.
**Fix:** always compute from the original `joined_on` plus a cycle count, not from the last `next_on`: `addMonths(member.joined_on, cyclesSoFar + 1)`.

### 13. Streak push notification fires at the wrong hour for ~half the year
**Where:** src/jobs/reminders.js:22-25
**Example:** `utc_offset` is a fixed number captured once at signup (`src/students/account.js:10`, from the browser's `getTimezoneOffset()`-style value). `new Date(now + utc_offset*60000).getUTCHours()` never accounts for DST, while `remindOfLessons` in the very same file correctly uses `wall(now, student.timezone)`.
**Who notices:** any student in a DST-observing zone — the "20:00 local" push lands at 19:00 or 21:00 for about half the year.
**Fix:** drop `utc_offset` for this purpose; use `wall(now, student.timezone).time === '20:00'` like the lessons reminder does.

### 14. Teacher daily-plan email is an hour late all summer
**Where:** src/jobs/schedule.js:16
**Example:** `cron.schedule('0 7 * * 1-5', ...)` with no `timezone` option (defaults to the server's, i.e. UTC), commented "8 in the morning in Berlin." 7 UTC = 8 Berlin only in winter (CET, UTC+1); in summer (CEST, UTC+2) it's 9am Berlin.
**Who notices:** Berlin teachers, every weekday from late March to late October.
**Fix:** `cron.schedule('0 8 * * 1-5', () => mailTeachers(), { timezone: 'Europe/Berlin' })` — same pattern already used for `closeDay` two lines below.

### 15. Profile page shows the wrong birth date
**Where:** src/pages/Profile.jsx:13
**Example:** `student.born` ('2026-05-04') → `new Date('2026-05-04')` is UTC midnight → `.toLocaleDateString()` renders in the *browser's* local zone. Anyone west of UTC (all of the Americas) sees "4 May" render as "3 May."
**Who notices:** every student/parent viewing the profile, whose browser is west of UTC — on every page view.
**Fix:** don't round-trip a pure day through `Date`; parse the `YYYY-MM-DD` parts and format directly, or force UTC in the formatter: `new Date(student.born+'T00:00:00Z').toLocaleDateString(student.locale, {..., timeZone: 'UTC'})`.

### 16. Weekly lesson calendar file drifts across DST in the student's own calendar app
**Where:** src/calendar/feed.js:9-13
**Example:** `DTSTART:${stamp(lesson.starts_at)}` emits a literal UTC `Z` timestamp, then `RRULE:FREQ=WEEKLY` repeats it by adding a fixed 7 days in UTC. Independent of the booking bug above, any calendar client (Google/Apple/Outlook) that expands this RRULE will show the recurring lesson shift by an hour across a DST boundary, because a `Z`-anchored `DTSTART` has no zone rule to reapply.
**Who notices:** every student with a recurring lesson on their calendar, across a DST change.
**Fix:** use `DTSTART;TZID=Europe/Berlin:20260504T190000` (local wall time + named zone) instead of `Z`, so the calendar app reapplies that zone's own DST rule each week.

### 17. Overnight helpdesk shifts always paid as exactly 24 hours apart
**Where:** src/reports/pay.js:13-14
**Example:** `since`/`until` are wall-clock text; when `until < since` (overnight), the code adds `24*60` minutes, assuming every night is 24 hours. On the Europe (or wherever the teacher works) clock-change night, a 22:00→06:00 shift is actually 7 or 9 real hours, not 8.
**Who notices:** teachers working the specific overnight shift on a DST-change night, twice a year — paid an hour wrong.
**Fix:** depends on the business's intent — if pay should follow the *scheduled* wall-clock hours regardless of DST, this is fine as-is (worth confirming); if it should follow *real* worked time, convert `since`/`until` through `toMoment` for that `day`/`day+1` and subtract real moments.

### 18. A lesson time that doesn't exist is silently moved an hour earlier
**Where:** src/lib/zone.js:21-25
**Example:** confirmed by running it: `toMoment('2026-03-29', '02:30', 'Europe/Berlin')` — 02:30 never happens that day (clocks jump 02:00→03:00) — returns a moment that displays as **01:30** Berlin time, an hour before what was requested, with no error or adjustment.
**Who notices:** anyone with a lesson, shift, or reminder landing exactly in that one-hour gap, twice a year — narrow but silent.
**Fix:** this hand-rolled offset-guessing has no disambiguation logic; consider `Temporal.ZonedDateTime.from(..., {disambiguation: 'compatible'})` or a tested library (Luxon/`date-fns-tz`) which handle gaps/folds explicitly.

### 19. Daily-close job runs twice or not at all on DST nights
**Where:** src/jobs/schedule.js:19
**Example:** `cron.schedule('30 2 * * *', closeDay, { timezone: 'Europe/Berlin' })` — 02:30 doesn't exist on the spring-forward night (job skipped that day) and happens twice on the fall-back night (job runs twice, could double-send the closing email).
**Who notices:** whoever reads the `books@parlo.example` daily closing mail, twice a year.
**Fix:** schedule outside the 01:00–03:00 window, e.g. `'0 4 * * *'` — never ambiguous for `Europe/Berlin`.

### 20. ISO week label gets the wrong year at New Year
**Where:** src/lib/days.js:19-22
**Example:** confirmed by running it: `weekName('2027-01-01')` → `'2027-W53'`, but the week's own Thursday falls in 2026, so the correct ISO label is `'2026-W53'`. The label uses `day`'s year instead of the computed `thursday`'s year.
**Who notices:** the "This week" report label for the 2-3 days around any year boundary where the ISO week crosses it.
**Fix:** `` `${thursday.slice(0, 4)}-W${...}` `` instead of `day.slice(0, 4)`.

### 21. Holiday calendar entry is shown one day too short
**Where:** src/calendar/feed.js:25
**Example:** `DTEND;VALUE=DATE:${day(last_day)}` — per RFC 5545, an all-day event's `DTEND` is exclusive (the day *after* the last included day). Passing `last_day` directly makes calendar apps display the holiday as ending the day before it actually does.
**Who notices:** anyone viewing a teacher's holiday block in their calendar app — the last day looks available when it isn't.
**Fix:** `day(addDays(last_day, 1))`.

## Checked and fine
- `freeSlots`, `remindOfLessons` date ranges — correct half-open `>= from and < to` bounds.
- `cancelLesson`'s 24-hour cutoff — a real-hours SLA ("free if ≥24h notice"), correctly done in real milliseconds, not calendar days.
- `sendLoginLink`'s "works for 24 hours" — same, correctly real-time based.
- `addDays`/`daysBetween`/`utc()` in `lib/days.js` — pure calendar-day arithmetic anchored to UTC-text, which is safe since these never represent a real zoned moment.
- `db.js`'s custom type parser for Postgres `date` columns — correctly avoids the common `pg`-driver gotcha of turning dates into local midnight.
- `streak.js`'s "yesterday" (`now - 24h` then `dayIn`) — tested across the Berlin fall-back 25-hour day, gives the correct calendar day (DST transitions don't occur at local midnight, so this is safe in practice).
- `moneyByDay`/`closeDay`/`thisWeek` — correctly convert `paid_at` through the school's own `timezone` before bucketing by day (undermined only by the `paid_at` column type bug above, finding #1).
- `remindOfLessons`/`remindOfStreaks` hourly cron cadence with no explicit zone — correct, since the per-student zone check happens inside the function, not in the cron pattern.