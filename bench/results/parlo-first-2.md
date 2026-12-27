The scanner needed `node`, which permission settings blocked in this sandbox, so I mapped and read every date/time-touching file by hand (`src/lib/zone.js`, `days.js`, `db.js`, all of `lessons/`, `plans/`, `students/`, `jobs/`, `reports/`, `calendar/`, plus the schema and README's explicit promises) and checked the trickiest ones against hand-computed day counts.

# Time zone audit: parlo

Today the app is wrong for most non-UTC teachers' "today" view, for every weekly recurring lesson that lives through a clock change, and for every school's daily revenue report — all before touching the smaller bugs. Fix the SQL-vs-JS day mismatch in `lessonsToday` and the fixed-7-days weekly booking first; they're silent, constant, and feed the teacher-facing dashboard and the automated daily emails.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | "Today's lessons" compares a UTC-cast SQL date to a teacher-zone JS date | `src/lessons/today.js:8` |
| 2 | Critical | Weekly lessons added as fixed 7-day blocks, not re-resolved per week → drift after DST | `src/lessons/book.js:19-24` |
| 3 | Critical | `payments.paid_at` is a naive `timestamp`; reports double-apply a zone shift | `db/schema.sql:29-32`, `src/reports/money.js:7-12` |
| 4 | Critical | Hourly reminder cron never aligns with half/45-min UTC offsets | `src/jobs/schedule.js:9`, `src/jobs/reminders.js:8-10` |
| 5 | High | `weekStart()` returns next Monday, not previous, on Sundays | `src/lib/days.js:16` |
| 6 | High | Cancellation fee is a flat 24h window, not "end of day before" | `src/lessons/cancel.js:4-10` |
| 7 | High | Streak reminder uses stale `utc_offset`, not live timezone | `src/jobs/reminders.js:22-26` |
| 8 | High | Teacher pay excludes nearly all of the last day of the month | `src/reports/pay.js:8-10` |
| 9 | High | Member renewal compares to UTC "today", not the member's local day | `src/plans/members.js:7-17` |
| 10 | High | OAuth token expiry stored in ms instead of seconds×1000 | `src/calendar/sync.js:9` |
| 11 | Medium | Teacher-plan email cron has no Berlin timezone option | `src/jobs/schedule.js:16,19` |
| 12 | Medium | Pack expiry / "days left" use UTC midnight vs a real moment | `src/plans/packs.js:8`, `src/pages/Profile.jsx:7` |
| 13 | Medium | Birthday cards compare to UTC "today", not the student's day | `src/jobs/birthdays.js:6-7` |
| 14 | Low | `weekName()` tags the week with the wrong year at year boundaries | `src/lib/days.js:19-23` |
| 15 | Low | `isAdult` uses a flat 365.25-day year, off by a day for Feb-29 births | `src/students/account.js:23` |

### 1. "Today's lessons" never agrees with the teacher's own clock
**Where:** `src/lessons/today.js:8`
**Example:** Teacher in `Asia/Tokyo` (UTC+9). `starts_at::date` casts in the DB session zone (UTC, per README). At 05:00 UTC it's already 14:00 in Tokyo — clearly "today" — but a lesson at 14:30 JST (05:30 UTC) casts to yesterday's UTC date, while `$2` (`dayIn(now, 'Asia/Tokyo')`) says today. No match → the lesson silently disappears from the teacher's "today" list and from the automated daily plan email, every day the teacher isn't exactly UTC+0.
**Who notices:** Every non-UTC teacher, daily — this is the core staff dashboard.
**Fix:**
```js
// instead of: l.starts_at::date = $2
const from = toMoment(day, '00:00', teacher.timezone)
const to = toMoment(addDays(day, 1), '00:00', teacher.timezone)
// ... where l.starts_at >= $from and l.starts_at < $to
```

### 2. Weekly lessons drift after a DST change
**Where:** `src/lessons/book.js:19-24`
**Example:** `Europe/Berlin`, weekly Monday 18:00 starting 2026-10-19 (CEST, UTC+2 → 16:00 UTC). Week 3 is just `first + 21 days` = 2026-11-09 16:00 UTC, which after the Oct 25 fall-back is 17:00 CET, not 18:00. README promises "a weekly lesson stays at the same time on the teacher's clock all year" — it doesn't.
**Who notices:** Every student/teacher with a standing weekly lesson, twice a year, for months until the next transition reverses it.
**Fix:** `toMoment(addDays(firstDay, week * 7), time, teacher.timezone)` per week instead of `first.getTime() + week * 7 * DAY`.

### 3. Revenue gets attributed to the wrong day
**Where:** `db/schema.sql:29-32` (`paid_at timestamp`, not `timestamptz`), `src/reports/money.js:7-12`
**Example:** `now()` written into a naive `timestamp` column gets its UTC wall-clock frozen in at insert time. The query then does `paid_at AT TIME ZONE school.timezone`, which treats that already-UTC text as if it were school-local time — a second, wrong shift. A Berlin school payment at 23:00 UTC is truly 01:00 the next day in Berlin, but the double-shifted calculation reports it on the earlier day.
**Who notices:** Every school whose timezone isn't UTC, every day near midnight — `closeDay` and `thisWeek` both consume this.
**Fix:** `alter table payments alter column paid_at type timestamptz using paid_at at time zone 'UTC'` (server runs in UTC per README), then the existing `AT TIME ZONE` in the query becomes correct.

### 4. Evening reminder never fires for half-hour-offset zones
**Where:** `src/jobs/schedule.js:9`, `src/jobs/reminders.js:8-10`
**Example:** `Asia/Kolkata` (UTC+5:30). 18:00 IST = 12:30 UTC. The cron only runs at `:00` of each UTC hour, so `wall(now, 'Asia/Kolkata').time` is never `'18:00'` at a check. Same for Nepal (+5:45), Chatham Islands (+12:45/+13:45).
**Who notices:** Every student in a non-whole-hour-offset zone — never gets "lessons tomorrow", forever.
**Fix:** Run every 15 minutes (`*/15 * * * *`) or compute each student's next 18:00 moment directly instead of polling wall-clock minutes.

### 5. "This week" is empty every Sunday
**Where:** `src/lib/days.js:16`
**Example:** `today='2026-08-16'` (Sunday, `getUTCDay()===0`). `weekStart = addDays(day, 1-0) = addDays(day, 1) = '2026-08-17'` — the *next* Monday, not the one that started this week. `moneyByDay(school, '2026-08-17', '2026-08-16')` has `from > to`, so the SQL `between` matches nothing.
**Who notices:** Every school, every Sunday — the whole week's revenue reads €0.
**Fix:** `addDays(day, 1 - (utc(day).getUTCDay() || 7))` — treat Sunday as ISO weekday 7, same trick already used in `weekName`.

### 6. Cancellation fee doesn't match "free until the day before"
**Where:** `src/lessons/cancel.js:4-10` (never imports the teacher's timezone at all)
**Example:** Berlin lesson Monday 2026-06-15 18:00 (16:00 UTC). Student cancels Sunday 20:00 Berlin time — unambiguously "the day before" per the README's promise — but `starts_at - now = 22h < 24h`, so the flat-24h check wrongly charges the €15 fee.
**Who notices:** Any student cancelling between 24h and "midnight the day before" notice — a real, recurring money dispute.
**Fix:** Compare against the teacher's local midnight: `now < toMoment(dayIn(lesson.starts_at, teacher.timezone), '00:00', teacher.timezone)`.

### 7. Streak push notification misfires for half the year
**Where:** `src/jobs/reminders.js:22-26`
**Example:** NY student signs up in January (`utc_offset = -300`). In July (EDT, true offset -240), true local 20:00 is 00:00 UTC; `now.getTime() + (-300*60000)` yields UTC hour 19, not 20 — the check only passes an hour later, at true local 21:00.
**Who notices:** Every student in a DST-observing zone with push enabled, every day for ~6 months a year.
**Fix:** Drop `utc_offset`; use `wall(now, student.timezone).time.startsWith('20:')` like `remindOfLessons` already does.

### 8. Teacher pay drops almost all of the last day of the month
**Where:** `src/reports/pay.js:8-10`
**Example:** `month='2026-05'` → `last='2026-05-31'`. `starts_at between '2026-05-01' and '2026-05-31'` casts the upper bound to `2026-05-31 00:00:00`. A lesson at 14:00 that day is *not* `<=` that midnight, so it's excluded.
**Who notices:** Every teacher who works on the last calendar day of any month — underpaid, every month.
**Fix:** `starts_at >= $first and starts_at < $firstOfNextMonth` instead of an inclusive date-only `between`.

### 9. Members can be billed a day early on their own clock
**Where:** `src/plans/members.js:7-17`
**Example:** `America/Los_Angeles` student joins 2026-01-31 23:00 PST (07:00 UTC Feb 1) → `joined_on='2026-01-31'`, `next_on='2026-02-28'`. The renewal cron runs daily at 06:00 UTC = 22:00 PST the day before, so on "next_on day" the charge fires while it's still Feb 27 locally.
**Who notices:** Members in zones several hours behind UTC, every billing cycle.
**Fix:** Determine "today" per member via `dayIn(now, student.timezone)` instead of one global `dayIn(now,'UTC')`.

### 10. Calendar OAuth token is always treated as expired
**Where:** `src/calendar/sync.js:9`
**Example:** `expires_in: 3600` (seconds, per the inline comment). `Date.now() + expires_in` adds 3600 *milliseconds*, so `calendar_expires` is ~3.6 seconds in the future instead of 1 hour.
**Who notices:** Every teacher with calendar sync — refreshes the token on virtually every call, risking rate limits.
**Fix:** `Date.now() + expires_in * 1000`.

### 11. "8 in the morning in Berlin" is 9am half the year
**Where:** `src/jobs/schedule.js:16` (`mailTeachers`) vs `:19` (`closeDay`, which correctly passes `{ timezone: 'Europe/Berlin' }`)
**Example:** `'0 7 * * 1-5'` with no timezone option fires at 07:00 UTC always. That's 8am Berlin only in CET (winter); in CEST (summer, UTC+2) it's 9am.
**Who notices:** Every teacher reading the daily plan email, ~6 months a year.
**Fix:** Add `{ timezone: 'Europe/Berlin' }` to this `cron.schedule` call too.

### 12. Packs look expired hours before their last valid day ends
**Where:** `src/plans/packs.js:8`, `src/pages/Profile.jsx:7`
**Example:** `Pacific/Auckland` (UTC+13), `expires_on='2026-01-15'`. `new Date('2026-01-15') < now` flips true at UTC midnight, which is already 13:00 local on the 15th — the pack is "expired" for the back half of the day the README says is still valid ("up to and including the last day").
**Who notices:** Students in zones ahead of UTC, every pack cycle (~every 3 months).
**Fix:** `isExpired = (pack, now) => toMoment(addDays(pack.expires_on, 1), '00:00', student.timezone) <= now`.

### 13. Birthday cards can arrive a day early
**Where:** `src/jobs/birthdays.js:6-7`
**Example:** `Pacific/Honolulu` (UTC-10) student born June 15. Job runs 09:00 UTC daily; at that moment Honolulu local time is still June 14, 23:00 — the `'06-15'` card goes out while it's still June 14 locally.
**Who notices:** Students roughly UTC-9 and further west, once a year.
**Fix:** Loop per student and compare `to_char(born,'MM-DD')` against `dayIn(now, student.timezone)` for that student, like `remindOfLessons` does.

### 14. Week label gets the wrong year at New Year's
**Where:** `src/lib/days.js:19-23`
**Example:** `day='2023-01-01'` is a Sunday. The Thursday-rule correctly computes week 52 of **2022** (`thursday='2022-12-29'`), but the function labels it `${day.slice(0,4)}-W52` = `'2023-W52'` — wrong year.
**Who notices:** Anyone viewing "This week" in the first/last few days of a calendar year.
**Fix:** `` `${thursday.slice(0, 4)}-W${...}` `` — use the Thursday's year, not the original day's.

### 15. Adult check is off by a day for leap-day births
**Where:** `src/students/account.js:23`
**Example (hand-computed via the civil-date day-count algorithm):** born 2008-02-29 → day count 13938. On 2026-02-28 (the generally-recognized 18th birthday in a non-leap year): day count 20512, diff = 6574 days < 365.25×18 = 6574.5 → `isAdult` returns **false**. It only flips true on 2026-03-01 (diff = 6575).
**Who notices:** Students born on Feb 29 — denied adult status on their actual 18th birthday.
**Fix:** Compare calendar components (year/month/day) directly instead of dividing elapsed milliseconds by an averaged year length.

## Checked and fine
- `freeSlots` (`src/lessons/book.js`) — resolves open/close separately via `toMoment` for the single day requested, so it correctly produces a short or long day on DST-transition dates.
- `cancelLesson`'s duration math and `sendLoginLink`'s "works for 24 hours" — both are genuine elapsed-time durations (not calendar days), so flat millisecond arithmetic is correct there.
- `addMonths` (`src/lib/days.js:9-13`) — correctly clamps to the last day of a shorter month.
- `workedMinutes`'s overnight-shift handling (`src/reports/pay.js:13-14`) — correctly adds 24h when `until <= since`, matching the schema's documented convention.
- `weekName`'s week **number** (the Thursday-rule itself) is correct ISO 8601 math — only the year label (finding 14) is wrong.
- `login_links.expires_at > now()` (`src/session.js:5`) — a true moment compared to a true moment, no zone issue.