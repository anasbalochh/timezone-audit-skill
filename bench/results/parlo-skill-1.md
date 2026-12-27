# Time zone audit: parlo

Money and pay figures are wrong **every single day** because a `timestamp` column with no zone is run through `AT TIME ZONE` backwards (`src/reports/money.js`), and teachers go unpaid for lessons given on the last day of most months (`src/reports/pay.js`). Fix those two first — they're the ones touching money.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Daily income is dated by subtracting the school's offset instead of adding it | `src/reports/money.js:9-10` |
| 2 | Critical | Lessons on the last day of the month are dropped from `workedMinutes` (teacher pay) | `src/reports/pay.js:9-10` |
| 3 | High | Weekly lesson time drifts by an hour across a DST change | `src/lessons/book.js:22` |
| 4 | High | `calendar_expires` stored as `Date.now() + seconds`, token "expires" in ~3.6s | `src/calendar/sync.js:9` |
| 5 | High | "This week" report is empty every Sunday | `src/lib/days.js:16` |
| 6 | High | A teacher's "today" list uses two different time zones for the day | `src/lessons/today.js:8-9` |
| 7 | High | Streak push reminder fires at the wrong local hour for ~half the year | `src/jobs/reminders.js:24`, schema `utc_offset` |
| 8 | High | Lesson times in the "tomorrow" email are shown in the server's zone, not the student's | `src/jobs/reminders.js:16` |
| 9 | High | Age check can say a student is a minor on the day they turn 18 | `src/students/account.js:23` |
| 10 | High | Members who join near month-end drift to an earlier billing day forever | `src/plans/members.js:17` |
| 11 | High | Students born on 29 February never get a birthday card | `src/jobs/birthdays.js:7` |
| 12 | Medium | Overnight helpdesk shifts always count as exactly 8h, ignoring DST | `src/reports/pay.js:13-14` |
| 13 | Medium | "Yesterday" skips a day right after a student's own clock change | `src/students/streak.js:13` |
| 14 | Medium | Pack expiry compared as UTC midnight against a real "now" | `src/plans/packs.js:8`, `src/pages/Profile.jsx:7` |
| 15 | Medium | Holiday calendar event ends one day early in Google/Outlook | `src/calendar/feed.js:24-25` |
| 16 | Medium | "8 in the morning in Berlin" cron comment is wrong for half the year | `src/jobs/schedule.js:16` |
| 17 | Low | ISO week label's year is wrong right around New Year | `src/lib/days.js:22` |
| 18 | Low | Birthday "today" computed in UTC, off by a day for the westernmost zones | `src/jobs/birthdays.js:6` |
| 19 | Low (unconfirmed) | `closeDay` has no guard against running twice on the Berlin fall-back night | `src/jobs/schedule.js:19` |

### 1. Money is dated backwards
**Where:** `src/reports/money.js:9-10`
**Example:** `payments.paid_at` is `timestamp` (no zone) — Postgres stores whatever UTC instant `now()` produced, e.g. `2026-06-15 23:00:00` for a payment at `2026-06-15T23:00:00Z`. `paid_at AT TIME ZONE 'Europe/Berlin'` *treats that naive value as if it already were Berlin time* and converts to UTC by subtracting the offset, giving `2026-06-15T21:00:00Z` → day **2026-06-15**. The real Berlin-local moment is `2026-06-16T01:00` (summer, UTC+2) → the correct day is **2026-06-16**. Every payment within ~2-4 hours of UTC midnight lands on the wrong day, every day.
**Who notices:** the school's bookkeeping — `thisWeek()` and the nightly `closeDay()` mail, every day, all year.
**Fix:** make the column a moment that says so, and stop re-interpreting it:
```sql
alter table payments alter column paid_at type timestamptz using paid_at at time zone 'UTC';
```
then just `paid_at at time zone $2` works as intended (converting a real moment into the school's wall clock).

### 2. Teachers aren't paid for the last day of the month
**Where:** `src/reports/pay.js:9-10`
**Example:** `month='2026-06'` → `first='2026-06-01'`, `last='2026-06-30'`. `starts_at between first and last` compares a `timestamptz` to a bare date, so `last` becomes `2026-06-30 00:00:00`. A lesson at `2026-06-30T14:00` is **excluded** — the query only ever includes the first instant of the last day.
**Who notices:** every teacher, every month, for lessons on the 30th/31st.
**Fix:** half-open range on the moment column:
```js
const last = addMonths(first, 1) // first day of NEXT month
// ... starts_at >= $2 and starts_at < $3
```

### 3. A weekly lesson doesn't stay at the same time after a clock change
**Where:** `src/lessons/book.js:19-23`
**Example:** booked 09:00 Europe/Berlin starting 2026-03-22. Verified: week 0 → 09:00 local, but after the 29 March DST jump, week 1 and week 2 land at **10:00** local (`first.getTime() + week*7*DAY` just adds fixed milliseconds). README promises "A weekly lesson stays at the same time on the teacher's clock all year."
**Fix:** recompute each occurrence from the wall time, not from the first moment:
```js
for (let week = 0; week < weeks; week++) {
  await query(..., [teacher.id, studentId, toMoment(addDays(firstDay, week * 7), time, teacher.timezone)])
}
```

### 4. Calendar token "expires" in 3.6 seconds
**Where:** `src/calendar/sync.js:8-9`
**Example:** OAuth returns `expires_in: 3600` (seconds, per the code's own comment). `Date.now() + expires_in` adds 3600 **milliseconds**, not 3600 seconds. The stored `calendar_expires` is ~3.6s in the future, so `calendarToken` refreshes on almost every call.
**Fix:** `Date.now() + expires_in * 1000`.

### 5. "This week" is empty every Sunday
**Where:** `src/lib/days.js:16`
**Example:** `weekStart('2026-05-10')` (a Sunday) returns `'2026-05-11'` — the Monday that *follows*, not the one that started the week, because `getUTCDay()` is `0` on Sunday and `1 - 0 = 1` instead of `-6`. `thisWeek()` then asks for `between weekStart(today) and today` with `from > to`, which returns nothing.
**Fix:** `addDays(day, 1 - (utc(day).getUTCDay() || 7))` (same trick already used correctly in `weekName`, two lines below).

### 6. A teacher's "today" list uses two zones for "today"
**Where:** `src/lessons/today.js:8-9`
**Example:** `dayIn(now, teacher.timezone)` picks the teacher's local day, but `l.starts_at::date` casts the moment to a date in the **database session's** zone (UTC, per the README), not the teacher's. A teacher in New York near their own midnight gets a "today" page built from mismatched day definitions.
**Fix:** compute the range in JS and filter with `>=`/`<`, as `freeSlots`/`remindOfLessons` already do:
```js
const from = toMoment(day, '00:00', teacher.timezone), to = toMoment(addDays(day,1), '00:00', teacher.timezone)
... where starts_at >= $2 and starts_at < $3
```

### 7. Streak reminder fires at the wrong hour for half the year
**Where:** `src/jobs/reminders.js:24`, `students.utc_offset`
**Example:** `utc_offset` is captured once at sign-up and never adjusted for DST, while the same row's `timezone` column (used correctly elsewhere via `wall()`) is DST-aware. A student who signs up in winter has a push notification meant for 20:00 local arrive at 19:00 or 21:00 once their zone enters daylight saving.
**Fix:** drop `utc_offset` for this purpose; use `wall(now, student.timezone).time` like `remindOfLessons` does one function above it.

### 8. Lesson times in the reminder email use the server's zone
**Where:** `src/jobs/reminders.js:16`
**Example:** `starts_at.toLocaleString(student.locale, {...})` has no `timeZone`, so it renders in the Node process's zone (UTC). The rest of the same function carefully works out the student's own zone with `wall()`/`toMoment()` — the email throws that away.
**Fix:** `starts_at.toLocaleString(student.locale, { timeZone: student.timezone, weekday: 'long', hour: '2-digit', minute: '2-digit' })`.

### 9. A student can be treated as a minor on their 18th birthday
**Where:** `src/students/account.js:23`
**Example:** born `2008-06-15T00:00Z`; checked at `2026-06-15T00:00Z` (the actual birthday) → `isAdult` returns **false**; it only flips to `true` the day after. `(now - born) / (365.25*DAY)` is a few hours short of 18.0 exactly at the calendar birthday because of leap-year rounding.
**Fix:** compare calendar fields, not a day-length average:
```js
const b = new Date(student.born), n = now
let age = n.getUTCFullYear() - b.getUTCFullYear()
if (n.getUTCMonth() < b.getUTCMonth() || (n.getUTCMonth() === b.getUTCMonth() && n.getUTCDate() < b.getUTCDate())) age--
return age >= 18
```

### 10. Monthly billing day drifts after a short month
**Where:** `src/plans/members.js:17`
**Example:** join `2026-01-31` → `next_on` sequence computed live: `2026-02-28, 2026-03-28, 2026-04-28, 2026-05-28, …` — it never returns to the 31st, because each renewal counts from the *last* `next_on`, not from `joined_on`. README: "pay each month on the day on which they joined, or on the last day if the month is shorter."
**Fix:** `addMonths(member.joined_on, monthsSinceJoin + 1)`, counting from the first date every time.

### 11. Students born on 29 February never get a card
**Where:** `src/jobs/birthdays.js:7`
**Example:** `to_char(born, 'MM-DD') = '02-29'` never matches `dayIn(now,'UTC').slice(5)` in a non-leap year — 3 years out of 4.
**Fix:** also match `'02-28'` in non-leap years (or `'03-01'`, whichever the business prefers) — this is a decision the product should make explicitly, not an accident of `to_char`.

### 12. Overnight shifts are always counted as exactly 8 hours
**Where:** `src/reports/pay.js:13-14`
**Example:** `since='22:00', until='06:00'` → `minutes(until)-minutes(since) = -960`, wrapped with `+ 24*60` → always `480` minutes (8h), regardless of whether that particular night had 23 or 25 hours where the shift happened.
**Fix:** if shifts matter to the minute, resolve `since`/`until` through `toMoment` for that `day` in the teacher's zone and take the real difference, rather than subtracting minute-of-day text.

### 13. "Yesterday" skips a day after a DST change
**Where:** `src/students/streak.js:13`
**Example:** confirmed by running it: for a New York student, at `2026-03-09T04:00Z` (just after local midnight), `dayIn(now - 24h, zone)` returns `'2026-03-07'`, not `'2026-03-08'` — the fixed 24-hour subtraction overshoots the 23-hour DST day (8 March) entirely.
**Fix:** `addDays(dayIn(now, zone), -1)`, same pattern already used for `tomorrow` in `reminders.js`.

### 14. Pack expiry mixes a day with a moment
**Where:** `src/plans/packs.js:8`, `src/pages/Profile.jsx:7`
**Example:** `expires_on='2026-06-30'` → `new Date('2026-06-30')` is UTC midnight. For a browser east of UTC, local time already reads `2026-07-01` early in the day; `left` (days remaining) under-counts by one for the first several hours of that reader's day, while the page still prints `valid until 2026-06-30` right next to it.
**Fix:** compare day-to-day (`daysBetween(dayIn(now, student.timezone), pack.expires_on)`), not day-to-moment.

### 15. Holiday ends a day early in calendar apps
**Where:** `src/calendar/feed.js:24-25`
**Example:** `first_day='2026-07-01', last_day='2026-07-05'` → `DTSTART;VALUE=DATE:20260701`, `DTEND;VALUE=DATE:20260705`. The iCalendar spec makes `DTEND` for all-day events **exclusive**; Google Calendar/Outlook will show the holiday as 1–4 July, dropping the 5th.
**Fix:** `DTEND;VALUE=DATE:${day(addDays(last_day, 1))}`.

### 16. Cron comment promises a zone the schedule doesn't use
**Where:** `src/jobs/schedule.js:16`
**Example:** `// at 8 in the morning in Berlin` next to `cron.schedule('0 7 * * 1-5', ...)` with no `timezone` option — runs at a fixed 07:00 UTC = 08:00 Berlin only in winter (CET); in summer (CEST) it's actually 09:00 Berlin.
**Fix:** `cron.schedule('0 8 * * 1-5', () => mailTeachers(), { timezone: 'Europe/Berlin' })`, as already done for `closeDay`.

### 17. ISO week label's year is wrong at year boundaries
**Where:** `src/lib/days.js:19-23`
**Example:** confirmed: `weekName('2027-01-01')` returns `'2027-W53'`. The week number (53) is correctly computed from that week's Thursday (31 Dec 2026), but the label's year comes from `day.slice(0,4)` (the input day's year) instead of the Thursday's year — the correct ISO label is `'2026-W53'`.
**Fix:** `return `${thursday.slice(0,4)}-W${...}``.

### 18. Birthday "today" is UTC, not the student's
**Where:** `src/jobs/birthdays.js:6`
**Example:** cron runs at 09:00 UTC; for a student in `UTC-11` that's 22:00 the *previous* local day — `dayIn(now, 'UTC')` used for the comparison doesn't match that student's actual local calendar date around the run.
**Fix:** compare per-student, like `renewMembers`'s `dayIn(now, student.timezone)`.

### 19. Possible double-send on the Berlin DST fall-back night (unconfirmed)
**Where:** `src/jobs/schedule.js:19`
**Example:** `closeDay` runs at `'30 2 * * *'` with `timezone: 'Europe/Berlin'`. On 2026-10-25, 02:30 Berlin time occurs twice; `closeDay` has no idempotency guard, so if `node-cron`'s zone-aware scheduler fires it twice that night, the books email for the same day goes out twice. I could not verify `node-cron`'s exact internal handling without running it live — flagging as a risk, not a confirmed defect.
**Fix:** give `closeDay` a dedupe (e.g. only send if a `books` row for that school/day wasn't already recorded), independent of how the scheduler behaves.

## Checked and fine

Of the 39 questions: **24 PROBLEM, 12 ok, 3 n/a**.

- **ok:** A3 (money.js's filter/grouping use the same zone param consistently — the operation itself is wrong, see #1, but not inconsistently so); B3 (all internal date text always carries an explicit `Z`, no naive-string ambiguity); C2 (`addMonths` correctly clamps 31 Jan → 28 Feb, doesn't overflow to March); C5 (24h login-link validity is genuinely meant in hours, matches its own text); E1/E2 (the nonexistent/doubled wall-time during a DST change is resolved by one shared function, `toMoment`, so every caller — booking, reminders, calendar — stays consistent with the others, even if the specific choice at the boundary is arbitrary); F2 (per-student jobs correctly re-evaluate each student's own zone every run, not one global day); F3 (hourly exact-match cron checks have no built-in catch-up, but this is generic cron behavior, not a date-logic defect); F5 (zone/time changes are read fresh every run); H2 (no raw `mm`/`hh` formats — `Intl` locale formatting is used throughout); H4 (all stored day strings are sortable ISO text).
- **n/a:** B2 (no local-midnight-then-`toISOString()` pattern found); C4 (no Feb-29-plus-a-year code path exists); G4 (months are taken as plain `'YYYY-MM'` input, not derived from a moment, so there's no zone to get wrong).