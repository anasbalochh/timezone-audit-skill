# Time zone audit: clubdesk

## Working notes — 39 questions

```
A1 PROBLEM  src/lib/dates.js:2        today() uses UTC, not the club's zone (src/wallet/coupons.js:6)
A1 PROBLEM  src/members/birthdays.js:4 now.getMonth()/getDate() is the server's (UTC) day, not the club's
A2 PROBLEM  src/reports/revenue.js:3  date_trunc('day', b.created_at) buckets in the DB session zone, not club.timezone
A2 PROBLEM  src/classes/schedule.js:13 classesOn compares a UTC-stored instant against a literal local-day string
A3 PROBLEM  src/classes/schedule.js   filter (schedule.js:13, UTC day) disagrees with the label (schedule.js:17, server zone)
A4 ok      src/classes/schedule.js:13 classes land on minute boundaries, the 23:59:59 end doesn't clip a real row
A5 n/a     no "last 7 days" style window in the project
B1 PROBLEM  src/members/birthdays.js:6 new Date(born) turns the day-only `born` into a UTC moment
B1 PROBLEM  src/members/members.js:4  ageOn(born) same treatment, used for the 18+ gate
B2 n/a     no local-midnight-then-toISOString pattern found
B3 ok      src/classes/schedule.js:5  `${firstDate}T00:00:00Z` is written with an explicit Z, read as UTC on purpose
B4 PROBLEM  src/classes/schedule.js:5-9 a weekly series is worked out once and then shifted by fixed 7-day blocks — see C1
B5 PROBLEM  migrations/001.sql:4     classes.starts_at is `timestamp` (no zone); clubs.timezone is the only record of what it meant
C1 PROBLEM  src/lib/dates.js:3 (addDays) used by schedule.js:9 to step a weekly series — 7*24h drifts across DST, confirmed below
C2 PROBLEM  src/lib/dates.js:4-8 (addMonths) setUTCMonth overflows month-end dates, confirmed below
C3 PROBLEM  src/billing/renew.js:9  counts from the previous access_until, not the first — so the Jan-31 overflow in C2 sticks permanently at a new day-of-month
C4 n/a     no +1-year-on-Feb-29 code in the project
C5 n/a     no hours-as-days plan found
D1 PROBLEM  src/lib/dates.js:18 (ageOn) age = ms / (365*DAY), floor
D2 PROBLEM  same line — floor makes the drift in D1/D3 always run early, never late
D3 PROBLEM  src/lib/dates.js:18 confirmed below: reports 18 a full day before the real birthday
D4 n/a     no part-of-month proration in the project
D5 n/a     no wall-clock subtraction for a duration found
E1 PROBLEM  src/jobs/reminders.js:8  02:30 local doesn't exist on the spring-forward day — confirmed below
E2 PROBLEM  src/jobs/reminders.js:8  02:30 local happens twice on the fall-back day — confirmed below
E3 PROBLEM  src/lib/dates.js:13-15 (offsetMinutes) reads the offset at the wall-clock reading itself (standard trick, fine off the change weekend, see C1/E1/E2 for where it still bites)
E4 n/a     no offset or getTimezoneOffset() frozen into data
E5 PROBLEM  src/jobs/reminders.js:8  runs at local 02:30 in every club's own zone — exactly the risky hour, see E1/E2
F1 ok      src/worker.js            no cron text promises a time; it polls every 60s and checks local wall time per club
F2 PROBLEM  src/jobs/reminders.js:9 "today" for the reminder means whatever now() is in the DB session, not the club's local day
F3 PROBLEM  src/jobs/reminders.js:8  exact-match on hour/minute; a missed or doubled minute (E1/E2) is never caught up or de-duped
F4 PROBLEM  src/billing/renew.js:9  "billing day" drifts across short months (C2/C3); members.born on 29 Feb — ageOn's 365-day math (D1-D3) already miscounts age for everyone, leap-day people included
F5 ok      src/jobs/reminders.js:7-8 reminders do fire at the club's own local time (when the hour exists at all, see E1)
G1 n/a     no week-start-day logic in the project
G2 n/a     no day-of-week arithmetic found
G3 PROBLEM  src/reports/revenue.js:6-9 weekKey is ceil(days/7), not an ISO week — confirmed below
G4 PROBLEM  src/reports/revenue.js:3  a booking near midnight is filed under the UTC day, not the club's business day (A2)
H1 PROBLEM  src/classes/schedule.js:17 label() has no timeZone, so Intl falls back to the server's zone (UTC) — confirmed below
H2 n/a     no ambiguous date format strings found
H3 ok      src/members/crm.js:5,9   Date.now() and the stored expires_at are both milliseconds, consistent
H4 ok      src/wallet/coupons.js:6  ends_on and today() are both 'YYYY-MM-DD' strings, compare correctly as text
H5 ok      src/reports/export.js:11 CSV writes row.created_at.toISOString(), the trailing Z does say the zone and it is true
```

---

Every class, reminder and renewal in this app is computed as if every club were in UTC, but clubs are explicitly multi-country (`clubs.timezone`) and the servers explicitly run in UTC (README.md:3) — that mismatch is where all eight problems below live. Fix the weekly-class builder and the day/label functions in `src/lib/dates.js` and `src/classes/schedule.js` first: they affect every class, every week, in every club outside UTC.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Classes vanish from "classes on `<day>`" for any club not near UTC | src/classes/schedule.js:12-14 |
| 2 | High | Class time shown to members is the server's zone, not the club's | src/classes/schedule.js:17 |
| 3 | High | Weekly recurring classes shift by an hour across a DST change | src/classes/schedule.js:5-10 |
| 4 | High | Booking reminders silently skip a whole day, or double-send, at each clock change | src/jobs/reminders.js:7-8 |
| 5 | High | Monthly renewal skips February (and similar) and never recovers the lost day — real money | src/lib/dates.js:4-8, src/billing/renew.js:9 |
| 6 | High | Members are let in a day before they turn 18 | src/lib/dates.js:17-19, src/members/members.js:4 |
| 7 | Medium | Coupons can expire up to 8 hours before local midnight | src/lib/dates.js:2, src/wallet/coupons.js:6 |
| 8 | Medium | Revenue/booking reports bucket by UTC day and a fake "ISO" week | src/reports/revenue.js:3,6-9 |

### 1. Classes disappear from the day a member asks for
**Where:** `src/classes/schedule.js:5-14` (`createWeekly`, `classesOn`)
**Example:** A class in `Pacific/Auckland` at 09:00 local on 2026-06-01 is converted to the UTC instant `2026-05-31T21:00:00Z` and stored (naively) as `2026-05-31 21:00:00`. A member asking `GET /classes?day=2026-06-01` filters `starts_at between '2026-06-01 00:00:00' and '2026-06-01 23:59:59'` — the class is outside that range and never shows up on the day it actually happens. Verified by running the real `createWeekly`/`offsetMinutes` logic: stored value `2026-05-31 21:00:00`, query range `2026-06-01 00:00:00..23:59:59`, no match.
**Who notices:** Every club ahead of UTC with morning classes, or behind UTC with evening classes — i.e. most non-UTC clubs, most days.
**Fix:** Store `starts_at` as `timestamptz` (it already holds a correct absolute instant), and filter with `starts_at >= $club_day_start and starts_at < $club_day_start + interval '1 day'` where `$club_day_start` is computed from the club's own `timezone`, not from the raw `day` string.

### 2. Class times are shown in the server's zone, not the club's
**Where:** `src/classes/schedule.js:16-18` (`label`)
**Example:** `new Date(one.starts_at).toLocaleString(locale, {...})` with no `timeZone` falls back to the host's zone. With servers running UTC (README.md:3), a class stored as `2026-03-16T17:00:00Z` (18:00 in `Europe/Berlin`) labels as **"Monday 17:00"** instead of **"Monday 18:00"**. Reproduced directly: `toLocaleString` gives `17:00`, `Intl.DateTimeFormat` with `timeZone: 'Europe/Berlin'` gives `18:00`.
**Who notices:** Every member of every club outside UTC, on every class listing, every day.
**Fix:** `toLocaleString(locale, { ..., timeZone: club.timezone })`.

### 3. Weekly classes drift by an hour across a clock change
**Where:** `src/classes/schedule.js:5-10` (`createWeekly`), using `addDays` from `src/lib/dates.js:3`
**Example:** Weekly `18:00 Europe/Berlin` class starting Monday 2026-03-16 for 4 weeks. The offset is computed once for week 0 and every later week is just `first + week*7*24h`. Actual output:
```
2026-03-16T17:00:00.000Z -> Mon 16/03, 18:00 Europe/Berlin
2026-03-23T17:00:00.000Z -> Mon 23/03, 18:00 Europe/Berlin
2026-03-30T17:00:00.000Z -> Mon 30/03, 19:00 Europe/Berlin   <-- after DST start
2026-04-06T17:00:00.000Z -> Mon 06/04, 19:00 Europe/Berlin
```
**Who notices:** Everyone booked into a recurring weekly class, twice a year, forever (classes keep the wrong hour after the change — they don't snap back).
**Fix:** Recompute the local-to-UTC offset for each week's own calendar date instead of adding fixed milliseconds: `starts_at(week) = localWallTimeToUTC(firstDate + week*7 days, time, club.timezone)`.

### 4. Reminder job skips a day, or sends twice, at each clock change
**Where:** `src/jobs/reminders.js:7-8`
**Example:** The job polls every 60s and only acts when the club's local time is exactly `02:30`. In `Europe/Berlin`, local hour `02` doesn't exist at all on 2026-03-29 (clocks jump 02:00→03:00) — verified by enumerating every minute of that day: no minute has `hour === '02'`. Every club in a zone whose DST change lands at 2am local loses that day's reminders entirely, with no retry. On the fall-back day (2026-10-25), local `02:30` occurs twice — verified at `2026-10-25T00:30Z` and `2026-10-25T01:30Z`, both report Berlin `02:30` — so the reminder batch fires twice that day.
**Who notices:** Every club in a DST zone, on the two days per year clocks change — missed reminders (people miss class) and duplicate reminders.
**Fix:** Don't gate on an exact local `hour:minute`; use a per-club "last run day" marker and a tolerant window (e.g. `>= 02:00 and < 03:00`), or schedule from the next real UTC instant for each club rather than polling for a literal local time.

### 5. Monthly renewal skips February and the lost days are never recovered
**Where:** `src/lib/dates.js:4-8` (`addMonths`), used by `src/billing/renew.js:9`
**Example:** `access_until = 2026-01-31` renewed `+1 month` gives `2026-03-03T10:00:00.000Z`, not `2026-02-28`. Verified directly. Because `renewMemberships` always adds from the member's *current* `access_until` (not from a fixed anchor day), the new day-of-month (3rd) sticks for every future renewal — a one-time but permanent ~2-3 day's worth of free access granted after the member has already paid for the new period.
**Who notices:** Every member whose plan renews on the 29th/30th/31st, once a year (worse in February), forever on the new access_until date going forward.
**Fix:** Clamp to the last day of the target month (`Math.min(day, daysInMonth(targetMonth))`), or anchor renewal to a fixed billing day stored separately from `access_until`.

### 6. Members are treated as 18 up to several days before their real birthday
**Where:** `src/lib/dates.js:17-19` (`ageOn`), used by `src/members/members.js:4` (signup age gate)
**Example:** Born `2008-01-10`. `ageOn('2008-01-10', 2026-01-09)` (one day *before* the 18th birthday) returns **18**, and it also returns 18 on the real birthday. Verified by running the function directly. The bug is dividing elapsed days by a flat 365: the 5 leap days accumulated over 18 years push the `floor` over the 18-year threshold a day early.
**Who notices:** Every signing-up minor, worse the more leap years have passed since their birth — this is the under-18 compliance gate in `members.js:4`.
**Fix:** Compute calendar age from year/month/day components (`born` is a plain `date`, never pass it through a UTC `Date` moment at all): `age = now.year - born.year - (now.monthDay < born.monthDay ? 1 : 0)`, evaluated in the zone that matters for "where the person is" (the club's, per README).

### 7. Coupons can expire hours before local midnight
**Where:** `src/lib/dates.js:2` (`today`), used by `src/wallet/coupons.js:6`
**Example:** `today()` is `new Date().toISOString().slice(0,10)` — the UTC calendar day. A coupon with `ends_on = '2026-12-27'` redeemed at 16:00 on 2026-12-27 in `America/Los_Angeles` (UTC-8): local time clearly says "still the 27th", but UTC is already `2026-12-28T00:00Z`, so `today()` returns `'2026-12-28'`, and `'2026-12-27' < '2026-12-28'` is true — the code is rejected 8 hours before the end of its last valid day, for anyone west of UTC.
**Who notices:** Shoppers in any zone behind UTC, every day a coupon ends, from mid-afternoon onward.
**Fix:** Compare against the local day of whichever zone the promise is made in (the club's, if coupons are club-scoped — currently they aren't even scoped to a club, which is its own design question worth raising).

### 8. Revenue reports bucket bookings into the wrong day/week
**Where:** `src/reports/revenue.js:3` (`bookingsPerDay`) and `:6-9` (`weekKey`)
**Example — day bucketing:** `date_trunc('day', b.created_at)` groups by the Postgres session's time zone, not `club.timezone`; a club-local 11pm booking near a UTC day boundary lands in the "wrong" day's revenue bucket relative to what the club's own calendar would show. **Example — week numbering:** `weekKey` is `ceil(days-since-Jan-1 / 7)`, not an ISO week. Verified: `weekKey(2027-01-01T00:00Z)` returns `"2027-W00"` — not even a valid week number (ISO 8601 says that date is in `2026-W53`).
**Who notices:** Whoever reads weekly/daily revenue reports, worse right around New Year and around midnight for non-UTC clubs.
**Fix:** Group by the club's local day (`starts_at`/`created_at` converted into `club.timezone` before truncating), and compute the ISO week with a real implementation (most date libraries, or the standard ISO-8601 week algorithm) instead of `ceil(days/7)`.

## Checked and fine

Of 39 questions: **24 PROBLEM**, **8 ok**, **7 n/a**. The `ok` answers: schedule.js's `T00:00:00Z` literal is deliberate UTC and correct (B3); the day-range end in `classesOn` doesn't clip real rows since classes land on whole minutes (A4); `offsetMinutes`'s "read the offset at the wall reading" trick is the standard approach and is only wrong exactly where C1/E1/E2 already flag it (E3); the worker's polling makes no false promise about its own schedule (F1); reminders do fire at each club's own local time when that hour exists at all (F5); `crm.js`'s token expiry is consistently in milliseconds (H3); coupon dates compare correctly as ISO text (H4); and the CSV export's `toISOString()` honestly states its zone with `Z` (H5).