# Time zone audit: parlo

Dates and times go wrong from booking to billing: the money report converts time zones backwards, cancellation fees are charged on lessons that should still be free, packs expire up to a day early, and members who joined on the 29th/30th/31st drift onto a different billing day forever. Fix `reports/money.js`'s `AT TIME ZONE` direction, `lessons/cancel.js`'s fee window and `plans/members.js`'s renewal matching first — they touch cash every day.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Money report converts time zone backwards on an untyped column | src/reports/money.js:9-10 |
| 2 | Critical | Cancellation fee charged on lessons that should still be free | src/lessons/cancel.js:7 |
| 3 | Critical | Reminder email shows UTC time, not the student's | src/jobs/reminders.js:16 |
| 4 | Critical | Lesson packs expire up to a day early | src/plans/packs.js:8 |
| 5 | Critical | Monthly charge matched against the wrong day | src/plans/members.js:13-14 |
| 6 | Critical | Billing day drifts permanently for 29th/30th/31st joiners | src/plans/members.js:17 |
| 7 | High | Weekly lesson shifts an hour across DST | src/lessons/book.js:19-23 |
| 8 | High | Teacher's "today" list uses the server's day, not theirs | src/lessons/today.js:8 |
| 9 | High | Lesson reminder never fires for half/45-min-offset zones | src/jobs/reminders.js:10 |
| 10 | High | Stored UTC offset goes stale every DST change | src/students/account.js:7-10, src/jobs/reminders.js:24 |
| 11 | High | Calendar token "expires" after ~3.6 seconds | src/calendar/sync.js:9 |
| 12 | High | Teacher mail cron ignores Berlin DST | src/jobs/schedule.js:16 |
| 13 | High | `weekStart` gives next Monday on a Sunday | src/lib/days.js:16 |
| 14 | High | Pay report drops almost all of the month's last day | src/reports/pay.js:10 |
| 15 | High | Adult/minor check drifts around the legal 18th-birthday boundary | src/students/account.js:23 |
| 16 | Medium | Week-name label uses the wrong year at year boundaries | src/lib/days.js:19-22 |
| 17 | Medium | Birthday card compared against UTC day, not the student's | src/jobs/birthdays.js:6-7 |
| 18 | Medium | Birthday on 29 Feb skipped 3 years out of 4 | src/jobs/birthdays.js:7 |
| 19 | Medium | Exported holiday ends one day early in calendar apps | src/calendar/feed.js:24-25 |
| 20 | Medium | Exported weekly lesson also shifts an hour across DST | src/calendar/feed.js:11,13 |
| 21 | Medium | "Books closed" mail skipped or doubled on DST nights | src/jobs/schedule.js:19 |
| 22 | Medium | Streak "yesterday" can land two days back after a 23-hour day | src/students/streak.js:13 |
| 23 | Low | Birthday/join date shown a day off for browsers west of UTC | src/pages/Profile.jsx:13,15 |
| 24 | Low | "Days left" counter uses the same day-as-UTC-moment bug | src/pages/Profile.jsx:7 |
| 25 | Low | Overnight shift pay ignores the real DST hour | src/reports/pay.js:13-14 |

### 1. Money report converts time zone backwards
**Where:** src/reports/money.js:9-10
**Example:** `payments.paid_at` is declared `timestamp` (no zone) in db/schema.sql:31. `paid_at at time zone $2` on a zone-less column tells Postgres "treat this as already being local time in `$2`, give me UTC" — the opposite of "convert this UTC moment into `$2`'s wall clock." A payment at real moment `2026-06-15T22:30Z` (00:30 on the 16th in `Europe/Berlin`) is stored as naive `2026-06-15 22:30:00`; the query hands it back as day `2026-06-15` either way, by accident, but at other hours the two readings diverge by the full offset in the wrong direction.
**Who notices:** every school outside UTC, every day — this feeds both `thisWeek` and the daily `closeDay` books-closed mail.
**Fix:** `payments.paid_at timestamptz`, and `(paid_at at time zone 'UTC' at time zone $2)::date`.

### 2. Cancellation fee charged on lessons that should still be free
**Where:** src/lessons/cancel.js:7
**Example:** README: "cancelled for free until the end of the day before, on the teacher's clock." For a 09:00 Berlin lesson on day D, that means free until `D 00:00` (9h before). The code's cutoff is `lesson.starts_at - 24h = (D-1) 09:00` — a stricter cutoff than promised for any lesson not starting exactly at midnight. A student cancelling at `(D-1) 20:00` (still within the promised free window, 4h before the real cutoff) is charged the €15 fee anyway.
**Who notices:** almost every cancellation, every day.
**Fix:** compare against `toMoment(dayIn(lesson.starts_at, teacher.timezone), '00:00', teacher.timezone)`, not a fixed 24h.

### 3. Reminder email shows UTC time, not the student's
**Where:** src/jobs/reminders.js:16
**Example:** `starts_at.toLocaleString(student.locale, {...})` with no `timeZone` uses the server's zone (UTC). A New York student's 14:00 local lesson (19:00Z) shows as "19:00" in the email.
**Who notices:** every student, every "lessons tomorrow" email — could cause missed lessons.
**Fix:** pass `timeZone: student.timezone` to `toLocaleString`.

### 4. Lesson packs expire up to a day early
**Where:** src/plans/packs.js:8
**Example:** `expires_on` is stored as text (e.g. `'2026-08-04'`, computed in the student's zone). `new Date('2026-08-04')` is `2026-08-04T00:00Z`. For a student in `America/Los_Angeles` (UTC-8), that instant is `2026-08-03T16:00` local — the pack is already "expired" 8 hours before its last valid day even begins locally, contradicting "valid... up to and including the last day."
**Who notices:** every student west of UTC, every pack expiry — lost paid-for lessons.
**Fix:** compare against `toMoment(addDays(pack.expires_on, 1), '00:00', student.timezone)`.

### 5. Monthly charge matched against the wrong day
**Where:** src/plans/members.js:13-14
**Example:** `next_on` is set from `dayIn(now, student.timezone)` at join time, but `renewMembers` matches it against `dayIn(now, 'UTC')`. A Hawaii student (`UTC-10`) with `next_on='2026-02-15'`: the daily cron fires at `06:00Z`, which is `2026-02-14T20:00` in Hawaii — the charge fires a day before the student's actual local due date. The exact-equality match also means a missed run is never retried.
**Who notices:** every member not in UTC, every month — real card charges, hard to reverse.
**Fix:** match per-member: `dayIn(now, member.timezone) = next_on`; use `>=` with a processed-flag instead of exact equality.

### 6. Billing day drifts permanently for 29th/30th/31st joiners
**Where:** src/plans/members.js:17
**Example:** Joined `2026-01-31` → `next_on` = `addMonths('2026-01-31',1)` = `'2026-02-28'`. Next cycle: `addMonths('2026-02-28',1)` = `'2026-03-28'`, not `'2026-03-31'` — the due date never returns to the 31st again, contradicting README: "pay... on the day on which they joined, or the last day if shorter."
**Who notices:** every member who joined on day 29–31, for the lifetime of their membership.
**Fix:** recompute from the original `joined_on` each time: `addMonths(member.joined_on, monthsSinceJoin)`.

### 7. Weekly lesson shifts an hour across DST
**Where:** src/lessons/book.js:19-23
**Example:** README: "A weekly lesson stays at the same time on the teacher's clock all year." `first = toMoment('2026-03-02','18:00','Europe/Berlin')` = `2026-03-02T17:00Z`. Week 4 (`2026-03-30`, after the Mar-29 spring-forward) is computed as `first + 4*7*DAY = 2026-03-30T17:00Z`, which is **19:00** Berlin local (CEST), not the requested 18:00.
**Who notices:** every weekly booking that spans a DST change, twice a year.
**Fix:** recompute each occurrence with `toMoment(addDays(firstDay, week*7), time, teacher.timezone)` instead of fixed millisecond arithmetic.

### 8. Teacher's "today" list uses the server's day, not theirs
**Where:** src/lessons/today.js:8
**Example:** Teacher in `Asia/Tokyo` (+9). At `now = 2026-06-15T10:00Z` (19:00 Tokyo), `dayIn(now, 'Asia/Tokyo') = '2026-06-15'`. A lesson at `2026-06-15T16:00Z` is `2026-06-16T01:00` Tokyo (tomorrow, 1 a.m.) — but `starts_at::date` casts in the UTC session zone, giving `'2026-06-15'`, so it wrongly appears on today's list (and in `mailTeachers`'s daily mail).
**Who notices:** teachers outside UTC, every day, worst near local midnight.
**Fix:** `l.starts_at at time zone 'UTC' at time zone $2 :: date = $3` (teacher's zone passed in), or filter with a moment range from `toMoment`.

### 9. Lesson reminder never fires for half/45-minute-offset zones
**Where:** src/jobs/reminders.js:10
**Example:** Cron runs on the hour, UTC minute `:00`. For `Asia/Kolkata` (+5:30), local minute is always `:30` at that tick, so `wall(now,zone).time.startsWith('18:')` is never true — the "lessons tomorrow" reminder is never sent to Kolkata (or Lord Howe, Chatham) students.
**Who notices:** every student in a half/45-minute-offset zone, every day, silently.
**Fix:** check a window (`'18:00'`–`'18:59'`) or mirror `remindOfStreaks`'s minute-aware offset arithmetic.

### 10. Stored UTC offset goes stale every DST change
**Where:** src/students/account.js:7-10 (capture), src/jobs/reminders.js:24 (use)
**Example:** `utc_offset` is captured once at signup (e.g. Berlin winter, `+60` min) and never refreshed. In summer (CEST, `+120`), `remindOfStreaks` still adds `60`, so the "20:00 local" push fires at 19:00 or 21:00 real local time.
**Who notices:** every student, roughly half the year.
**Fix:** derive the offset live from `offsetAt(now, student.timezone)` instead of storing a number; drop the stored `utc_offset` column.

### 11. Calendar token "expires" after ~3.6 seconds
**Where:** src/calendar/sync.js:9
**Example:** `expires_in` from the OAuth response is seconds (comment: `// expires_in: 3600`), but `Date.now()` is milliseconds. `Date.now() + 3600` adds 3.6 seconds, not an hour.
**Who notices:** every calendar sync after the first few seconds — forces a refresh-token call on nearly every request, risking rate-limit lockout of the calendar integration.
**Fix:** `Date.now() + expires_in * 1000`.

### 12. Teacher mail cron ignores Berlin DST
**Where:** src/jobs/schedule.js:16
**Example:** Comment: "the plan of the day, at 8 in the morning in Berlin." Cron is `'0 7 * * 1-5'` with no `timezone` option (unlike `closeDay`'s job three lines below, which does pass one) — fixed at 07:00 UTC. That's 08:00 Berlin only in winter (CET); in summer (CEST) it's 09:00.
**Who notices:** every teacher, every weekday, about half the year.
**Fix:** `cron.schedule('0 8 * * 1-5', mailTeachers, { timezone: 'Europe/Berlin' })`.

### 13. `weekStart` gives next Monday on a Sunday
**Where:** src/lib/days.js:16
**Example:** `addDays(day, 1 - utc(day).getUTCDay())`. On a Sunday, `getUTCDay()===0`, so `1-0=1`: `weekStart('2026-05-03')` (a Sunday) returns `'2026-05-04'` — the Monday *after*, not the Monday that starts that week (`'2026-04-27'`).
**Who notices:** every school's "This week" report, every Sunday — produces an empty/future range.
**Fix:** `addDays(day, (1 - (utc(day).getUTCDay() || 7)))` — i.e. treat Sunday as day 7.

### 14. Pay report drops almost all of the month's last day
**Where:** src/reports/pay.js:10
**Example:** `starts_at between $2 and $3` where `$3='2026-05-31'` on a `timestamptz` column — Postgres casts that to `'2026-05-31 00:00:00'`, so the range is really `[May 1 00:00, May 31 00:00)`-ish, excluding nearly all of May 31st's lessons from that month's worked-minutes total.
**Who notices:** every teacher, every month — undercounts pay.
**Fix:** `starts_at >= $2 and starts_at < $3` where `$3` is the first day of the *next* month.

### 15. Adult/minor check drifts around the legal 18th-birthday boundary
**Where:** src/students/account.js:23
**Example:** `(now - new Date(student.born)) / (365.25 * DAY) >= 18`. `new Date(student.born)` parses the date-only text as UTC midnight (wrong zone for the day), and dividing by `365.25` doesn't track real calendar years — the 18-year threshold can flip several days before or after the actual birthday.
**Who notices:** every student, right at the parental-consent boundary — a compliance gate, not just a display bug.
**Fix:** compare year/month/day components directly (or use `Temporal.PlainDate` arithmetic) instead of a day-count divide.

### 16. Week-name label uses the wrong year at year boundaries
**Where:** src/lib/days.js:19-22
**Example:** `weekName('2027-01-01')`: `thursday` correctly resolves to `'2026-12-31'` and `week` correctly computes `53`, but the label is built as `` `${day.slice(0,4)}-W53}` `` using `day`'s year (`2027`) → `"2027-W53"`. Correct ISO label is `"2026-W53"`.
**Who notices:** schools viewing "This week" right around New Year's — once a year.
**Fix:** `` `${thursday.slice(0,4)}-W${...}` ``.

### 17. Birthday card compared against UTC day, not the student's
**Where:** src/jobs/birthdays.js:6-7
**Example:** `today = dayIn(now, 'UTC')`, ignoring `student.timezone` entirely. For a student in `Pacific/Auckland` (+12/+13), at the 09:00Z cron tick their local calendar day has already advanced past UTC's — the card can land a day off from their actual local birthday.
**Who notices:** students far from UTC, once a year each.
**Fix:** compute "today" per student via `dayIn(now, student.timezone)`.

### 18. Birthday on 29 Feb skipped 3 years out of 4
**Where:** src/jobs/birthdays.js:7
**Example:** `to_char(born, 'MM-DD') = $1` where `$1` is today's `MM-DD`. In a non-leap year, no date ever equals `'02-29'`, so a student born on 29 Feb never gets a match.
**Who notices:** everyone born on 29 Feb, 3 years out of 4.
**Fix:** also match `'02-28'` in non-leap years (or `'03-01'`, per the business's preferred rule).

### 19. Exported holiday ends one day early in calendar apps
**Where:** src/calendar/feed.js:24-25
**Example:** `DTEND;VALUE=DATE:${day(last_day)}`. Per RFC 5545, a whole-day `DTEND` is exclusive — a holiday from `first_day` to `last_day` inclusive needs `DTEND = last_day + 1`. As written, the last day of every holiday doesn't show as part of it.
**Who notices:** every teacher's holiday, every time, in their calendar app.
**Fix:** `DTEND;VALUE=DATE:${day(addDays(last_day, 1))}`.

### 20. Exported weekly lesson also shifts an hour across DST
**Where:** src/calendar/feed.js:11,13
**Example:** `DTSTART:${stamp(lesson.starts_at)}` (an absolute `...Z` timestamp) with `RRULE:FREQ=WEEKLY` and no `TZID`. Calendar apps recur a `Z`-timed rule in literal UTC steps, so the imported event shows the same 1-hour DST shift as finding #7, independent of whatever the server stores.
**Who notices:** any student who relies on their own calendar app rather than the live site, twice a year.
**Fix:** emit `DTSTART;TZID=Europe/Berlin:...` with a floating local time.

### 21. "Books closed" mail skipped or doubled on DST nights
**Where:** src/jobs/schedule.js:19
**Example:** `cron.schedule('30 2 * * *', closeDay, { timezone: 'Europe/Berlin' })`. On 2026-03-29 (spring forward, 02:00→03:00) `02:30` never occurs that night — the run can be skipped. On 2026-10-25 (fall back) `02:30` occurs twice — the run can fire twice, duplicating that day's email.
**Who notices:** every school, twice a year.
**Fix:** schedule outside the 1–3 a.m. window (e.g. `04:30`), or make the job idempotent/run-once-per-date.

### 22. Streak "yesterday" can land two days back after a 23-hour day
**Where:** src/students/streak.js:13
**Example:** `America/New_York`, spring-forward night 2026-03-08 (23-hour day). At local `2026-03-09T00:30` (`2026-03-09T04:30Z`), `now - 24h = 2026-03-08T04:30Z`, which is still pre-transition EST (`-5`) → local `2026-03-07T23:30` → day `'2026-03-07'`, not the correct `'2026-03-08'`.
**Who notices:** students active right after local midnight on the day following a spring-forward, twice a year — a real streak can be wrongly broken.
**Fix:** `yesterday = addDays(dayIn(now, student.timezone), -1)` (calendar subtraction, not a fixed 24h).

### 23. Birthday/join date shown a day off for browsers west of UTC
**Where:** src/pages/Profile.jsx:13,15
**Example:** `new Date(student.born)` / `new Date(student.created_at)` parse date-only text as UTC midnight; `.toLocaleDateString()` then renders in the browser's local zone. A student born `'1995-05-04'` viewed from `America/Los_Angeles` shows "May 3."
**Who notices:** students/viewers in zones west of UTC, every page view.
**Fix:** parse the date-only fields as calendar dates (e.g. split on `-` and build with explicit year/month/day, not `new Date(text)`).

### 24. "Days left" counter uses the same day-as-UTC-moment bug
**Where:** src/pages/Profile.jsx:7
**Example:** Same `new Date(pack.expires_on)` pattern as finding #4, now feeding a displayed countdown — can disagree with #4's actual (also wrong) enforcement, confusing users either way.
**Who notices:** every student viewing their pack, cosmetic but confusing.
**Fix:** compute `daysBetween(dayIn(now, student.timezone), pack.expires_on)` using the calendar-day helpers already in `lib/days.js`.

### 25. Overnight shift pay ignores the real DST hour
**Where:** src/reports/pay.js:13-14
**Example:** `minutes(until) - minutes(since)` (wall-clock subtraction) always gives a shift from `22:00` to `06:00` as 8 hours, even on the night the clocks change, when it's really 7 or 9 real hours.
**Who notices:** helpdesk teachers with night shifts, twice a year — minor pay discrepancy.
**Fix:** convert `since`/`until` to real moments via `toMoment` for that shift's zone/date and subtract, if "real hours worked" is the intended pay basis (confirm with the business — may be an accepted simplification).

## Checked and fine

39 questions answered: **29 PROBLEM, 8 ok, 2 n/a**

- **A (which day is it)** 5/5 PROBLEM — findings 1,5,8,14,17,22
- **B (moments/days/wall times)** 3 PROBLEM (4,7,15,20 — day-as-moment & fixed-ms-for-all-weeks), 1 ok (`toMoment`'s consistent `Z`-anchored two-step conversion), 1 n/a (no local-midnight-to-UTC date-picker pattern found)
- **C (adding)** 3 PROBLEM (6,7,11 — weekly fixed-ms, billing drift, seconds/ms mixup), 2 ok (`addMonths`'s Jan-31→Feb-28 clamp is correct and matches the stated business rule)
- **D (counting)** 3 PROBLEM (15,24,25), 1 ok (`daysBetween`'s calendar-day-text arithmetic is DST-safe), 1 n/a (no month-proration-by-real-days logic exists)
- **E (clocks changing)** 4 PROBLEM (7,21,10 — gap/fold nights and stale stored offset), 1 ok (`offsetAt` is re-evaluated per call rather than cached/reused across days)
- **F (jobs/reminders)** 5/5 PROBLEM — findings 5,9,12,17,18
- **G (weeks/months/years)** 3 PROBLEM (13,14,16), 1 ok (Monday-start convention is applied consistently)
- **H (reading/showing)** 3 PROBLEM (3,11,19,20), 2 ok (no ambiguous date formats; no inconsistent string sorting of mixed date formats found)