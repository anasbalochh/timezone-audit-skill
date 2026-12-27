## Date/time audit — parlo

Walked every file touching dates, times, or timezones (`src/lib/days.js`, `src/lib/zone.js`, the cron jobs, lessons/plans/reports, and the schema). The codebase mostly does the right thing (wall-clock math via `Intl.DateTimeFormat`, UTC-anchored day arithmetic), but there's a recurring theme: **UTC-day and local-day are used interchangeably where they aren't interchangeable**, plus one straight arithmetic bug.

### 1. `weekStart` is wrong on Sundays — breaks the "This week" report
`src/lib/days.js:16`
```js
export const weekStart = (day) => addDays(day, 1 - utc(day).getUTCDay())
```
`getUTCDay()` returns `0` for Sunday, so `1 - 0 = 1`: it adds a day, returning **next** Monday instead of the Monday that started the current week (should be `-6`). `weekName` right below it uses the correct ISO "Thursday trick," so this one sticks out as the odd one.
Impact: `thisWeek()` (`src/reports/money.js:17`) calls `moneyByDay(school, weekStart(today), today)`. Every Sunday, `from` ends up one day **after** `to`, so the SQL `between $3 and $4` range is inverted and the week's report comes back empty for every school, every week, on that one day.

### 2. Member renewal compares a local-timezone date to a UTC date
`src/plans/members.js`
- `join()` stores `next_on = addMonths(dayIn(now, student.timezone), 1)` — a calendar date computed in the **student's** timezone.
- `renewMembers()` checks `where next_on = $1` with `$1 = dayIn(now, 'UTC')` — "today" in **UTC**.

These are two different frames for the same concept. For any student not in UTC, "today" in their zone and "today" in UTC disagree for part of every day, so the stored renewal date doesn't line up with the day the cron actually checks against. This directly risks charging (`charge()`) a student a day early or late depending on their offset — worth fixing since money is involved.

### 3. `addMonths` applied cumulatively drifts the billing anniversary
`src/plans/members.js:17`: `addMonths(member.next_on, 1)` each cycle operates on the **previous, already-clamped** `next_on`, not the original `joined_on`. A student who joins on the 31st gets `next_on` clamped to the 28th/30th the first time a short month is hit — and from then on every subsequent renewal is computed from that clamped date, so the billing day permanently creeps earlier and never returns to the 31st. (`addMonths` itself, `days.js:9-13`, is implemented correctly — this is a drift bug from how it's chained, not a bug in the function.)

### 4. `mailTeachers` cron contradicts its own comment and ignores DST
`src/jobs/schedule.js:15-16`
```js
// The plan of the day, at 8 in the morning in Berlin
cron.schedule('0 7 * * 1-5', () => mailTeachers())
```
No `{ timezone: 'Europe/Berlin' }` is passed (unlike `closeDay` two lines below, which correctly pins it). So this runs at 07:00 in whatever zone the process itself runs in — year-round, with no DST adjustment. Even taking the comment at face value, `7 !== 8`. In Berlin terms this fires at 08:00 CET in winter but 09:00 CEST in summer (if the server is UTC), one hour later than intended for half the year.

### 5. `remindOfStreaks` uses a stale fixed offset instead of the timezone
`src/jobs/reminders.js:24`
```js
const hour = new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()
```
`student.utc_offset` is captured once at sign-up (`src/students/account.js:10`, from the browser) and never updated, while `remindOfLessons` right above it correctly uses live `wall(now, student.timezone).time`. For any student in a DST-observing zone, `utc_offset` is wrong for roughly half the year, so the "remind at 20:00 local" streak push fires an hour off from what `remindOfLessons`' 18:00 check would compute for the same student. Two mechanisms for "what's the local hour," one of them rotting.

### 6. Pack expiry/"days left" treats a local calendar date as UTC midnight
`src/plans/packs.js:8` `isExpired = (pack, now) => new Date(pack.expires_on) < now`, and `src/pages/Profile.jsx:7` does the equivalent for "days left."
`expires_on` is a plain date computed via `addMonths(dayIn(now, student.timezone), 3)` — i.e., a date meaningful in the student's local calendar. But `new Date('2026-08-04')` parses as **UTC midnight**. For a student behind UTC (e.g. US Eastern, -5), that instant is already 7pm the previous evening in their own timezone — so the pack reads as expired, and "days left" ticks down, hours before the local expiry date has even started. For students ahead of UTC the skew runs the other way. The "This week"/"days left" numbers shown to the student won't match their own clock.

### 7. Birthday job uses UTC day for a personal, timezone-bound event
`src/jobs/birthdays.js:6`: `dayIn(now, 'UTC')` — every other job that needs "today for this person" (`remindOfLessons`, `streak`, `renewMembers`'s `join`) uses the person's own `timezone`. Birthdays don't. A student's birthday email will land a day early or late relative to their own calendar depending on offset, which is exactly the kind of thing a birthday message shouldn't get wrong.

### 8. `workedMinutes` compares timestamptz to bare date strings
`src/reports/pay.js:10`: `starts_at between $2 and $3` where `$2`/`$3` are plain `'YYYY-MM-DD'` strings, not timezone-qualified. Postgres will cast those using its own session timezone, not the teacher's — so lessons right at the start/end of the month can be included/excluded based on the DB server's configured zone rather than the teacher's, inconsistent with `moneyByDay` (`reports/money.js:9`) which correctly does `paid_at at time zone $2`.

### 9. `toMoment` is a one-shot DST approximation
`src/lib/zone.js:22-24`: it guesses the offset using the *guess* instant rather than the resolved target instant. Right at a DST transition this can be off by the size of the jump (up to an hour), so a lesson booked for a wall-clock time inside the "spring forward" gap or "fall back" overlap can resolve to the wrong UTC instant. Low frequency (only matters for bookings in the ~1-hour transition window, twice a year per zone) but worth knowing since `bookWeekly`/`freeSlots`/`remindOfLessons` all depend on it.

---
**Priority to fix:** #1 and #2/#3 are the clearest bugs with real-world impact (a broken report, and money-moving renewal logic). #4–#8 are a consistent pattern of UTC-vs-local-day confusion that's worth a single pass to standardize. #9 is a known-tradeoff edge case, fine to leave with a comment if you decide it's not worth the complexity of iterating to a fixed point.