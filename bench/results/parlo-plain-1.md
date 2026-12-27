## Date/Time Code Audit — parlo scheduling app

I read through every date/time touchpoint: `src/lib/days.js`, `src/lib/zone.js`, the cron jobs, lessons/plans/reports modules, the schema, and `Profile.jsx`. Summary: the core UTC-anchored day arithmetic (`days.js`) and the IANA-timezone wall-clock helper (`zone.js`) are well designed, but several call sites use them inconsistently, and two bugs sit directly inside the library functions.

### High severity

1. **`weekStart()` is wrong for Sundays** — `src/lib/days.js:16`
   `addDays(day, 1 - utc(day).getUTCDay())`. For Monday–Saturday this correctly walks back to that week's Monday. For Sunday (`getUTCDay()===0`) it computes `1-0=+1`, returning the **next** day instead of the Monday 6 days earlier. Contrast with `weekName()` two lines below, which handles the same case with `|| 7` — this function was never given that fix. Effect: `thisWeek()` (`src/reports/money.js:15-19`) calls `moneyByDay(school, weekStart(today), today)`; on any Sunday, `from` ends up one day *after* `to`, so the "This week" page returns an empty/garbage range every single Sunday.

2. **Weekly recurring lessons drift across DST** — `src/lessons/book.js:19-24`
   `bookWeekly` computes the first occurrence correctly via `toMoment(firstDay, time, teacher.timezone)`, but then generates the other weeks with `new Date(first.getTime() + week * 7 * DAY)` — raw millisecond addition. If a DST transition falls between two scheduled weeks, the lesson shifts by an hour in the teacher's local time (e.g. a 15:00 Berlin lesson becomes 14:00 or 16:00 the week DST changes), even though the rest of the codebase (`toMoment`, `addDays`+`toMoment`) is careful to re-resolve wall-clock time through the zone each time.

3. **`payments.paid_at` has the wrong SQL type** — `db/schema.sql:31` vs `src/reports/money.js:9-10`
   Every other instant column in the schema is `timestamptz` (`lessons.starts_at`, `exercises.done_at`, `login_links.expires_at`), but `payments.paid_at` is a bare `timestamp`. `moneyByDay` then does `paid_at at time zone $2`. For a `timestamp` column, `AT TIME ZONE` means "interpret this naive value as wall-clock time in zone X and convert to UTC" — the opposite of the "convert this UTC instant to zone X" semantics the code wants (and gets correctly for `timestamptz` columns elsewhere). Depending on the DB session's timezone setting (never pinned in `src/lib/db.js`), this silently shifts every payment by an offset, moving it into the wrong revenue day in `thisWeek()` and `closeDay()` — a correctness bug with direct financial-reporting impact.

4. **`renewMembers` checks membership renewal date against the wrong timezone** — `src/plans/members.js:7-8` vs `12-13`
   `join()` stores `next_on` as `dayIn(now, student.timezone)` (the student's local calendar day). `renewMembers()` later compares `next_on` against `dayIn(now, 'UTC')`. For any student not in UTC, the renewal job can fire a day early/late relative to the day they actually joined on, causing a subscription to be charged on the wrong date or skipped/doubled near midnight boundaries.

### Medium severity

5. **`utc_offset` is a stale snapshot, not DST-aware** — `src/jobs/reminders.js:24` vs `db/schema.sql:11` / `src/students/account.js:9-11`
   `student.utc_offset` is captured once at sign-up from the browser and never updated. `remindOfStreaks` uses it (`new Date(now.getTime() + student.utc_offset*60_000).getUTCHours()`), while the sibling function in the *same file*, `remindOfLessons`, correctly uses the DST-aware `wall(now, student.timezone)`. For any student in a DST-observing zone, `remindOfStreaks` will fire exactly one hour off from the intended local 20:00 for half the year.

6. **Pack expiry mixes local-day semantics with UTC-instant comparison** — `src/plans/packs.js:6, 8` and `src/pages/Profile.jsx:7`
   `buyPack` sets `expires_on` to `addMonths(dayIn(now, student.timezone), 3)` — a day computed in the student's own timezone. `isExpired` then does `new Date(pack.expires_on) < now`, which parses the date string as **UTC midnight** and compares to the real current instant, and `Profile.jsx` does the same for the "days left" counter. A student with a positive UTC offset (e.g. Tokyo) will see their pack marked expired, or lose a day in the countdown, hours before their local day actually ends.

7. **`weekName()` labels weeks with the wrong year at year boundaries** — `src/lib/days.js:19-23`
   The week number is correctly computed from the Thursday of the ISO week, but the returned string uses `day.slice(0,4)` (the input day's own year) instead of the Thursday's year. Example: `weekName('2025-12-29')` — Dec 29 2025 is a Monday whose Thursday is Jan 1 2026 (ISO week 1 of 2026) — produces `"2025-W01"` instead of the correct `"2026-W01"`.

8. **`mailTeachers` cron has no timezone despite the comment** — `src/jobs/schedule.js:16`, `19`
   The comment says "at 8 in the morning in Berlin," and `closeDay` right below it correctly pins `{ timezone: 'Europe/Berlin' }`. The `mailTeachers` schedule (`'0 7 * * 1-5'`) has no timezone option, so it runs at a fixed 7:00 server time — only matching 8:00 Berlin during CET (winter); during CEST (summer) teachers get the daily plan at 9:00 Berlin time instead of 8:00.

### Low severity / worth a look

9. **`isAdult` uses an averaged year length** — `src/students/account.js:23`: `(now - born) / (365.25*DAY) >= 18`. This approximates rather than counts actual calendar years, and can misclassify a student as adult/minor up to roughly a day around their real 18th birthday — notable since this gates a legal "parent must agree" check.

10. **`toMoment` resolves DST with a single non-iterative guess** — `src/lib/zone.js:22-25`. It computes the UTC offset at an initial guess instant and applies it once; for local times that fall in a DST "spring-forward" gap or "fall-back" overlap, the result can be off by the DST delta instead of handled as ambiguous/non-existent. Low impact since lesson times rarely land exactly on a transition, but worth knowing.

11. **Birthday check is pinned to UTC, not the student's timezone** — `src/jobs/birthdays.js:6`: `dayIn(now, 'UTC')`. The cron runs once at 9:00 UTC; students far from UTC may get their "happy birthday" email a calendar day early or late relative to their own local date.

### What's solid
- `days.js`'s UTC-anchored `addDays`/`addMonths`/`daysBetween` avoid local-time DST pitfalls entirely by doing all arithmetic through `Date.UTC`.
- `zone.js`'s `wall()`/`dayIn()`/`offsetAt()` correctly use `Intl.DateTimeFormat` per-zone rather than fixed offsets.
- `money.js`'s `thisWeek`/`closeDay` (aside from bugs #1 and #3 above) and `lessonsToday`/`streak` consistently thread `student`/`school`/`teacher.timezone` through `dayIn`/`wall`.
- `pay.js`'s overnight-shift handling (`length > 0 ? length : length + 24*60`) is correct.