# Time zone audit: parlo (skill8)

The clock, the day, and the zone get mixed up in several places that touch money, legal compliance, and recurring bookings — not just cosmetic display. The two that need fixing first are the broken revenue reports (naive `timestamp` column) and the billing day that permanently drifts for anyone who joins on the 29th–31st.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | `payments.paid_at` has no time zone, so `at time zone` runs backwards | db/schema.sql:31, src/reports/money.js:9-10 |
| 2 | Critical | Monthly renewal date drifts permanently for anyone who joins on day 29–31 | src/plans/members.js:17 |
| 3 | High | Weekly recurring lessons shift by an hour across a DST change | src/lessons/book.js:19-24 |
| 4 | High | "This week" report is broken every Sunday | src/lib/days.js:16 |
| 5 | High | Payroll silently drops almost all of the last day of the month | src/reports/pay.js:9-10 |
| 6 | High | Parental-consent check is still "no" on the student's actual 18th birthday | src/students/account.js:23 |
| 7 | High | Birth date and pack-expiry date shown a day off depending on the viewer's zone | src/pages/Profile.jsx:7,13; src/plans/packs.js:8 |
| 8 | High | Renewal job checks "today" in UTC against a day stored in the student's own zone | src/plans/members.js:7-8,13 |
| 9 | High | Streak push reminder uses a stale fixed offset instead of the student's zone, wrong for months around DST | src/jobs/reminders.js:24 |
| 10 | Medium | Teacher's "today" page filters by the database session's zone, not the teacher's | src/lessons/today.js:8 |
| 11 | Medium | Lesson reminder fires at :30/:45 instead of 18:00 for half/quarter-hour-offset zones | src/jobs/reminders.js:10 |
| 12 | Medium | Students born Feb 29 never get a birthday card except in leap years | src/jobs/birthdays.js:6-7 |
| 13 | Medium | Week label uses the wrong year at the ISO year boundary | src/lib/days.js:19-22 |
| 14 | Medium | Streak "yesterday" skips a calendar day right after a spring-forward night | src/students/streak.js:13 |

### 1. `paid_at` has no time zone, so the money reports go backwards
**Where:** db/schema.sql:31 (`paid_at timestamp not null default now()` — every other moment column in the file is `timestamptz`); used by src/reports/money.js:9-10
**Example:** Postgres treats `timestamp without time zone AT TIME ZONE zone` as "this naive value already *is* local time in `zone`, convert it to UTC" — the opposite of what's needed to convert a UTC moment to a school's local day. Since `paid_at` lost its zone on the way in, every `moneyByDay`/`thisWeek`/`closeDay` query buckets payments into the wrong day for any school not in UTC.
**Who notices:** every school's owner, every day — the daily close-of-books mail and the weekly report.
**Fix:** `alter table payments alter column paid_at type timestamptz using paid_at at time zone 'UTC';` and change the schema to `timestamptz`.

### 2. Billing day drifts forever for anyone who joins on the 29th–31st
**Where:** src/plans/members.js:17 — `addMonths(member.next_on, 1)`
**Example:** joined Jan 31 → next_on becomes Feb 28 (correctly clamped) → next renewal computes `addMonths('2026-02-28', 1)` = Mar 28, then Apr 28, May 28… Verified by running the function: it never returns to the 31st. The member is charged on the 28th every month, forever, instead of the day they actually signed up for.
**Who notices:** any member who joined on day 29, 30 or 31 — permanently, and the stored `next_on` values already in the database are wrong and won't self-correct.
**Fix:** derive each `next_on` from `joined_on` (`addMonths(joined_on, monthsElapsed + 1)`), not from the previous `next_on`.

### 3. Weekly lessons drift an hour across a DST change
**Where:** src/lessons/book.js:19-24, `bookWeekly`
**Example:** teacher in Europe/Berlin, lesson booked weekly at 18:00 starting 2026-03-15. Verified by running the code: week 0 and 1 land at 18:00 local as expected; week 2 (2026-03-29, the day Berlin's clocks spring forward) lands at **19:00** local, and stays at 19:00 every week after, because the code adds a fixed `7 * DAY` in milliseconds instead of recomputing the moment for the new calendar day.
**Who notices:** every teacher/student with a weekly recurring lesson that spans a DST boundary (twice a year) — their lesson silently moves an hour.
**Fix:** for each week, recompute with `toMoment(addDays(firstDay, week * 7), time, teacher.timezone)` instead of adding milliseconds to the first moment.

### 4. "This week" report is broken every Sunday
**Where:** src/lib/days.js:16 — `weekStart = (day) => addDays(day, 1 - utc(day).getUTCDay())`
**Example:** `getUTCDay()` is 0 on Sunday, so `1 - 0 = 1`: verified `weekStart('2026-05-03')` (a Sunday) returns `'2026-05-04'` — the Monday *after* that Sunday, not the Monday that starts its week (which should be `2026-04-27`). `weekName()` in the same file correctly handles this with `|| 7`; `weekStart` doesn't.
**Who notices:** every school, every Sunday — `thisWeek()` in src/reports/money.js:17 calls `moneyByDay(school, weekStart(today), today)` with `from` now *after* `to`, giving an empty or nonsensical week.
**Fix:** `addDays(day, 1 - (utc(day).getUTCDay() || 7))`.

### 5. Payroll drops almost the entire last day of the month
**Where:** src/reports/pay.js:9-10
**Example:** `last = addDays(addMonths(first, 1), -1)` gives a bare day string like `'2026-05-31'`. `starts_at between $2 and $3` compares a `timestamptz` column to that literal, which Postgres reads as `2026-05-31 00:00:00+00`. Every lesson on May 31 that starts after midnight UTC — i.e. almost the whole day — falls outside the range.
**Who notices:** every teacher, every month — their worked-hours total for the month is short.
**Fix:** `starts_at >= $2 and starts_at < $3` with `$3` = the first day of the *next* month.

### 6. Parental-consent check is still "no" on the actual 18th birthday
**Where:** src/students/account.js:23 — `(now - new Date(student.born)) / (365.25 * DAY) >= 18`
**Example:** born 2008-03-01. Verified by computing the formula at the real 18th birthday (2026-03-01): age comes out to 17.9986, so `isAdult` returns **false** on the birthday itself and only flips true the day after. It also mixes a Day (`born`, no zone) with a Moment (`now`), adding further slop depending on server/browser offset.
**Who notices:** every student, right around their birthday — the exact moment the "needs a parent" gate is supposed to lift.
**Fix:** compare calendar dates directly (e.g. compute the actual 18th-birthday date and check `now >= that date`), not a 365.25-day average, and don't parse a Day as a Moment.

### 7. Birth date and pack-expiry date shown a day off
**Where:** src/pages/Profile.jsx:7,13,15; src/plans/packs.js:8
**Example:** `student.born = '1998-07-04'` (a Day). `new Date(student.born)` is midnight UTC; `.toLocaleDateString()` renders it in the *viewer's* zone. Verified: with the browser in `America/Los_Angeles` it displays **"3 July 1998"**, a day early. The same pattern (`new Date(pack.expires_on) < now` / `Math.floor((new Date(pack.expires_on) - now) / DAY)`) means a pack described as "valid until 2026-08-04" actually expires at **00:00 UTC on that day**, not at the end of the day in the student's own zone — up to a full day early for students east of UTC.
**Who notices:** any viewer whose zone is west of UTC sees the wrong birth date every time they open their profile; students east of UTC lose part of their last pack day.
**Fix:** never pass a Day through `new Date()`. Parse `'YYYY-MM-DD'` components directly for display, and compare `expires_on` by calendar day (`dayIn(now, student.timezone) > expires_on`), not as a moment.

### 8. Renewal job compares UTC "today" against a day stored in the student's zone
**Where:** src/plans/members.js:7-8 (`join`, stores `joined_on`/`next_on` via `dayIn(now, student.timezone)`) vs. :13 (`renewMembers`, checks `next_on = dayIn(now, 'UTC')`)
**Example:** verified at the actual cron fire time (06:00 UTC, src/jobs/schedule.js:12): a student in `America/Los_Angeles` has local day `2026-05-04` while `renewMembers` is matching against UTC day `2026-05-05` — a full calendar day apart.
**Who notices:** members whose own time zone's day boundary doesn't line up with UTC's at 06:00 UTC — their renewal/charge can run on the wrong day or be missed.
**Fix:** use the same day definition everywhere — either always UTC, or always re-derive per member via `dayIn(now, student.timezone)`.

### 9. Streak reminder hour uses a stale fixed offset
**Where:** src/jobs/reminders.js:24 — `new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()`
**Example:** `student.utc_offset` is a plain integer captured once (src/students/account.js:10, `body.offset`), while `student.timezone` (an IANA name, used correctly elsewhere in the same file via `wall()`/`dayIn()`) is DST-aware. For any DST-observing zone, `utc_offset` is only correct for half the year; the push notification's "is it 20:00 for this student" check is off by an hour for months at a time.
**Who notices:** every student in a DST-observing zone, continuously, until they happen to re-trigger a profile update.
**Fix:** compute the hour with `wall(now, student.timezone).time`, the same way `remindOfLessons` already does — drop `utc_offset` from this calculation entirely.

### 10. Teacher's "today" list filters by the wrong zone
**Where:** src/lessons/today.js:8 — `l.starts_at::date = $2`
**Example:** `$2` is correctly computed as `dayIn(now, teacher.timezone)`, but `starts_at::date` truncates the `timestamptz` column using the **database session's** time zone (typically UTC), not the teacher's. A lesson just after local midnight in a zone ahead of the session zone (or just before, in a zone behind it) can be filtered into the wrong day even though the lookup value was computed correctly.
**Who notices:** teachers whose zone differs from the DB session zone, on lessons near their local midnight.
**Fix:** `where l.starts_at >= $2 and l.starts_at < $3` with `$2`/`$3` as the start/end moments of the teacher's day (`toMoment(day, '00:00', teacher.timezone)` and the next day), as `remindOfLessons` already does elsewhere.

### 11. Lesson reminder fires late for half/quarter-hour-offset zones
**Where:** src/jobs/reminders.js:10 — `wall(now, student.timezone).time.startsWith('18:')`, checked by an hourly cron (src/jobs/schedule.js:9)
**Example:** verified by sampling every UTC hour: for `Asia/Kolkata` (UTC+5:30) the wall-clock minute is always `:30`, so the check only ever matches at **18:30**, never 18:00. (Nepal at +5:45 would similarly land at 18:45.)
**Who notices:** every student in a half/quarter-hour-offset zone (India, Sri Lanka, Iran, Nepal…), every day — the "tomorrow's lessons" email arrives 30-45 minutes later than the stated 18:00.
**Fix:** run the cron every 15 or 30 minutes instead of hourly, or track which students have already been reminded today and check on a finer grain.

### 12. Birthday cards never reach Feb-29 students outside leap years
**Where:** src/jobs/birthdays.js:6-7
**Example:** `today = dayIn(now, 'UTC').slice(5)` only ever equals `'02-29'` in a leap year; `to_char(born, 'MM-DD') = $1` then never matches in 2026, 2027, 2029…
**Who notices:** the small number of students born on Feb 29 — they get a card roughly 1 year in 4.
**Fix:** on Feb 28 in a non-leap year, also treat students born Feb 29 as having their birthday (a product decision, but the current code is a silent, total miss, not a choice).

### 13. Week label uses the wrong year at the ISO year boundary
**Where:** src/lib/days.js:19-22, `weekName`
**Example:** verified: `weekName('2027-01-01')` through `weekName('2027-01-03')` all return `'2027-W53'`. ISO-8601 puts those days in week 53 of **2026** (the correct label, matching the `thursday` computation inside the same function, is `'2026-W53'`); the final line builds the string from `day.slice(0,4)` (the input's own year) instead of the week-year it just computed.
**Who notices:** anyone reading the "This week" report title for the first few days of a new year, in years where the previous year has an ISO week 53 (about every 5-6 years, e.g. 2026→2027).
**Fix:** build the label from `thursday.slice(0, 4)`, not `day.slice(0, 4)`.

### 14. Streak "yesterday" skips a day after a spring-forward night
**Where:** src/students/streak.js:13 — `dayIn(new Date(now.getTime() - DAY), student.timezone)`
**Example:** verified for `America/New_York` at 00:00:30 local on 2026-03-09 (just after the night the clocks spring forward): subtracting a fixed 24h real-time lands the calculation in `2026-03-07`, skipping `2026-03-08` entirely, because March 8 only had 23 real hours that day.
**Who notices:** any student in a DST-observing zone who checks their streak within about an hour after local midnight on the day following a spring-forward — a real streak can be reported as broken even though they did an exercise "yesterday."
**Fix:** compute yesterday from the calendar day, not a fixed duration: `addDays(dayIn(now, student.timezone), -1)` (the project's own `addDays` on day-strings), not `now.getTime() - DAY`.

## Checked and fine

Of the 39 questions: **14 PROBLEM** (above), **~17 ok**, **~8 n/a** (no matching code — e.g. no month-end-only billing-day cron, no float seconds/ms mixing, no text-sorted dates, no explicit `+HH:MM`/`'EST'` offsets stored).

Notably **ok**: `addMonths` correctly clamps 31 Jan → 28/29 Feb (src/lib/days.js:9-13); `remindOfLessons`/`freeSlots`/`cancelLesson` use proper half-open moment ranges; `login_links` and pack-lesson "free until 24h before" are genuine durations, not calendar days, and are implemented as real moment arithmetic; `toMoment` resolves a nonexistent local time (DST gap) deterministically rather than crashing (tested at 02:30 Europe/Berlin-equivalent in New York); `closeDay`/`thisWeek`'s use of `school.timezone` for "today" is correct in principle (only the underlying `paid_at` column and `weekStart` are broken, see #1 and #4).

One risk I flagged but **couldn't confirm with a live example** (installing `node-cron` to test it was not approved in this session): `cron.schedule('30 2 * * *', …, { timezone: 'Europe/Berlin' })` in src/jobs/schedule.js:19 runs at 02:30 Berlin time — a moment that doesn't exist on the spring-forward night and occurs twice on the fall-back night. Worth checking node-cron's actual behavior directly before relying on it.