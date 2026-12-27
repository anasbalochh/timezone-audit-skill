# Time zone audit: clubdesk

Nothing in this codebase asks "in whose time zone?" before touching a date — classes, reminders, memberships, birthdays and a third‑party token all treat the server's clock (or UTC) as if it were the club's, the member's, or the clock's own owner. The two to fix first: `addMonths` permanently drifts a member's billing day forward every time it crosses a short month, and the CRM token's expiry is written in milliseconds while the library hands back seconds, so it expires 1000× too soon.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Membership renewal date drifts forward forever past short months | src/lib/dates.js:4-7, src/billing/renew.js:9 |
| 2 | Critical | CRM OAuth token is treated as expiring in seconds, not milliseconds | src/members/crm.js:9 |
| 3 | Critical | Class time is displayed in the server's zone, not the club's | src/classes/schedule.js:17 |
| 4 | High | A weekly class permanently shifts by one hour after a clock change | src/classes/schedule.js:9 (src/lib/dates.js:3) |
| 5 | High | "Classes on day X" filters by UTC calendar day, not the club's | src/classes/schedule.js:12-14 |
| 6 | High | A 17‑year‑old is treated as 18 and allowed to sign up early | src/lib/dates.js:17-18, src/members/members.js:4 |
| 7 | High | Reminder job never fires on the EU spring‑forward night, fires twice on the fall‑back night | src/jobs/reminders.js:7-8 |
| 8 | Medium | "Today" for a coupon's expiry is the server's UTC day, not any club's local day | src/lib/dates.js:2, src/wallet/coupons.js:6 |
| 9 | Medium | Birthday match compares in the server's day/month, ignoring the club's zone | src/members/birthdays.js:4-8 |
| 10 | Medium | `classes.starts_at` has no time zone, unlike every other moment column | migrations/001.sql:4 |
| 11 | Low | Half-open day range is missing its last second | src/classes/schedule.js:13 |
| 12 | Low | `weekKey` is not a real ISO week (unused today) | src/reports/revenue.js:6-8 |

### 1. Billing date drifts forward forever
**Where:** src/lib/dates.js:4-7, called from src/billing/renew.js:9
**Example:** `addMonths('2026-01-31', 1)` gives **2026-03-03** (should be 2026-02-28); the next renewal then adds a month to *that* drifted date, so it never comes back to the 31st. Verified: `addMonths(addMonths('2026-01-31',1),1) = 2026-04-03`.
**Who notices:** Every member whose plan renews on the 29th/30th/31st — they get extra free days every cycle, permanently, and the "billing day" silently migrates across the month.
**Fix:**
```js
export function addMonths(date, months) {
  const next = new Date(date)
  const day = next.getUTCDate()
  next.setUTCDate(1)
  next.setUTCMonth(next.getUTCMonth() + months)
  const last = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 0)).getUTCDate()
  next.setUTCDate(Math.min(day, last))
  return next
}
```
Also anchor renewal from the member's original billing day, not from the previous (possibly already-drifted) `access_until`.

### 2. CRM token expiry mixes seconds and milliseconds
**Where:** src/members/crm.js:9
**Example:** OAuth `expires_in` is seconds (e.g. `3600` = 1 hour per RFC 6749). The code does `Date.now() + fresh.expires_in`, i.e. adds 3600 **milliseconds**. Verified: the token is marked expired 3.6 seconds after being refreshed, not 3600 seconds.
**Who notices:** Every call to `pushMember` after the first ~4 seconds re-triggers a refresh; since "a refresh token works once" (the code's own comment), concurrent calls race to consume the same refresh token and the integration breaks.
**Fix:**
```js
Date.now() + fresh.expires_in * 1000
```

### 3. Class time shown in the server's zone, not the club's
**Where:** src/classes/schedule.js:17
**Example:** A class booked for 09:00 Europe/Berlin is stored as 08:00 UTC. `label()` calls `toLocaleString(locale, {...})` with no `timeZone`, so it renders in whatever zone the Node process happens to run in — in this audit's sandbox it printed "13:00"; on a server pinned to UTC it would print "08:00". Either way, never "09:00".
**Who notices:** Every member of every non‑UTC club, on every class, every day.
**Fix:**
```js
export function label(one, locale, timezone) {
  return new Date(one.starts_at).toLocaleString(locale, { timeZone: timezone, weekday: 'long', hour: '2-digit', minute: '2-digit' })
}
```
and pass `req.club.timezone` in src/server.js:18.

### 4. Weekly class permanently drifts an hour across a clock change
**Where:** src/classes/schedule.js:9, using the fixed-24h `addDays` from src/lib/dates.js:3
**Example:** A Berlin class booked at 09:00 starting 2026-03-23 (before the March 29 spring-forward): week 0 lands at 09:00 Berlin, but week 1 and every week after land at **10:00** Berlin — verified directly. The offset is computed once for the first class and then just carried forward by fixed 24‑hour multiples.
**Who notices:** Everyone booked into that weekly series, every week for the rest of its run, after the clocks change.
**Fix:** recompute the offset for each week from its own local wall time, not by adding days to the first instant:
```js
for (let week = 0; week < weeks; week++) {
  const day = addCalendarDays(firstDate, week * 7)   // string arithmetic on YYYY-MM-DD
  const wall = new Date(`${day}T00:00:00Z`)
  wall.setUTCHours(hour, minute)
  const starts = new Date(wall.getTime() - offsetMinutes(wall, club.timezone) * 60000)
  await query('insert into classes (...) values (...)', [club.id, title, starts, capacity, priceCents])
}
```

### 5. "Classes on day X" ignores the club's time zone
**Where:** src/classes/schedule.js:12-14
**Example:** `classesOn(club, '2026-03-23')` builds the range `'2026-03-23 00:00:00'`–`'2026-03-23 23:59:59'` as literal strings, never touching `club.timezone`. A Los Angeles class at 22:00 local on March 23 is stored around `2026-03-24 05:00` — outside that range entirely, so it shows up under the wrong day.
**Who notices:** Any club not near UTC, for any class in the evening or early morning local time.
**Fix:** convert the requested local day to a UTC range using `club.timezone` (same `offsetMinutes` helper used in `createWeekly`), and use a half-open range (`>= start and < start+1day`) instead of `00:00:00`–`23:59:59` (fixes #11 too).

### 6. Under-18 signup gate can be bypassed days early
**Where:** src/lib/dates.js:17-18, called from src/members/members.js:4
**Example:** `ageOn` divides elapsed days by a flat 365. Verified: someone born 2008-06-15 (true 18th birthday 2026-06-15) is already reported as age 18 on **2026-06-11**, four days early, because of accumulated leap days.
**Who notices:** Every member near a birthday boundary, worse the older they are — and this gates actual signup eligibility.
**Fix:**
```js
export function ageOn(born, now = new Date()) {
  const b = new Date(born)
  let age = now.getUTCFullYear() - b.getUTCFullYear()
  const hadBirthday = now.getUTCMonth() > b.getUTCMonth() ||
    (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() >= b.getUTCDate())
  return hadBirthday ? age : age - 1
}
```

### 7. Reminder job: missed entirely or sent twice around a clock change
**Where:** src/jobs/reminders.js:7-8, run every 60s from src/worker.js:7
**Example:** the job only fires when a club's local time is exactly `02:30`. In Europe/Berlin, local 02:00–02:59 is **skipped** on the March spring-forward Sunday (verified: 02:30 never occurs) and occurs **twice** on the October fall-back Sunday (verified: 02:30 occurs at both 00:30 and 01:30 UTC). More generally, any tick that's late or skipped (GC pause, the job already holding the lock) causes that club to get zero reminders that whole day, with no retry.
**Who notices:** Members of European clubs lose their class reminder on the spring day and get it twice on the fall day; any club can silently lose a whole day's reminders if a single tick is missed.
**Fix:** track "already sent for this club's local calendar day" (e.g. in Redis/DB) instead of matching one exact minute:
```js
const now = localParts(new Date(), club.timezone)
const key = `reminders:${club.id}:${now.year}-${now.month}-${now.day}`
if ((now.hour > '02' || (now.hour === '02' && now.minute >= '30')) && await redis.set(key, '1', { NX: true, EX: 90_000 })) {
  // send
}
```
This naturally sends exactly once per local day even when 02:30 is skipped (hour is already past it) or repeated (the key is already set).

### 8. Coupon expiry uses the server's UTC day, not any club's
**Where:** src/lib/dates.js:2, src/wallet/coupons.js:6
**Example:** `today()` is `new Date().toISOString().slice(0,10)` — the **UTC** calendar day. Verified: at `2026-05-04T22:30Z` (15:30 in Los Angeles, 00:30 in Berlin the *next* day), `today()` returns `2026-05-04`, which matches Los Angeles' local day but not Berlin's.
**Who notices:** Whoever redeems a coupon near midnight UTC gets a date that matches some timezones and not others; since `coupons` has no club/timezone of its own, there's no "right" zone to use without a product decision — but silently picking the server's UTC day (which also depends on whatever `TZ` the Node process happens to run with) is not that decision.
**Fix:** decide the policy explicitly (e.g. "coupons end at 23:59:59 UTC") and compare in the database with `ends_on < current_date at time zone 'UTC'`, so it doesn't depend on the app server's local `TZ` setting at all.

### 9. Birthday match uses the server's day, not the club's
**Where:** src/members/birthdays.js:4-8
**Example:** `now.getMonth()`/`now.getDate()` are the **server's local** month/day; `club.timezone` is passed into `birthdaysToday` but never read. For a club in, say, Australia, the server's UTC day can differ from the club's local day by most of a day.
**Who notices:** Members whose birthday falls near the club's local midnight get their "happy birthday" the wrong calendar day, or missed, relative to the club's own clock.
**Fix:**
```js
export async function birthdaysToday(club) {
  const { rows } = await query('select id, name, born::text from members where club_id = $1 and born is not null', [club.id])
  const now = localParts(new Date(), club.timezone)
  return rows.filter(({ born }) => born.slice(5) === `${now.month}-${now.day}`)
}
```

### 10. `classes.starts_at` has no time zone, unlike every other moment column
**Where:** migrations/001.sql:4
**Example:** `members.access_until`, `bookings.created_at`, `jobs.run_at` and `stripe_events.received_at` are all `timestamptz`; `classes.starts_at` is plain `timestamp`. Its meaning then depends entirely on whichever process reads or writes it agreeing on a time zone — today that happens to work because every process is run with `TZ=UTC` (per the README), but nothing enforces that, and one misconfigured worker silently corrupts every class time.
**Who notices:** No one yet — this is a latent risk, not a visible symptom today.
**Fix:** `alter table classes alter column starts_at type timestamptz using starts_at at time zone 'UTC';` and change the column definition in future migrations.

### 11. Day filter's upper bound drops the last second of the day
**Where:** src/classes/schedule.js:13
**Example:** `starts_at between '... 00:00:00' and '... 23:59:59'` excludes anything at `23:59:59.5` or later and double-counts the instant `00:00:00` if a caller ever queries two adjacent days. Minor on its own, but it's part of the same filter as finding #5 and should be fixed together with a half-open range.
**Who notices:** Rare — only a class starting in the last second of a day.
**Fix:** see #5's half-open range fix.

### 12. `weekKey` is not a real ISO week
**Where:** src/reports/revenue.js:6-8
**Example:** `Math.ceil((date - Date.UTC(year,0,1)) / 86_400_000 / 7)` is not the ISO‑8601 week definition — it doesn't move late‑December dates into week 1 of the next year or early‑January dates into week 53 of the previous year the way ISO weeks do. Currently unused (no route calls `bookingsPerDay`/`weekKey`), so no live impact yet.
**Who notices:** No one today; whoever wires this report up next will inherit mislabeled weeks around every year boundary.
**Fix:** use a library's ISO week formatter (e.g. date-fns `format(date, "RRRR-'W'II")`) instead of the hand-rolled calculation.

## Checked and fine

Of the 39 questions: **19** turned up a problem (consolidated into the 12 findings above, since several questions point at the same line), **6** were checked and are fine, **14** do not apply to this code.

Fine, with the line that makes it true:
- B3 — schedule.js:5 reads `${firstDate}T00:00:00Z` with an explicit `Z`, so it's deliberately UTC, not ambiguous.
- E4 — the time zone always comes from `club.timezone` (an IANA name), never a fixed offset.
- C5/H3-adjacent — src/lib/rate-limit.js uses seconds consistently for the Redis TTL.
- F1 — worker.js runs in-process `setInterval`, not OS cron; reminders.js explicitly computes each club's local time via `Intl` rather than assuming the job's own zone.
- H4 — all date comparisons found are either `timestamptz` vs `timestamptz` or `YYYY-MM-DD` text, both of which sort correctly as text.
- H5 — src/reports/export.js:11 uses `toISOString()`, which states its zone (`Z` = UTC) and that is true.

Not applicable (no such code found): A5 (no yesterday/tomorrow/last-7-days logic), B2 (no local-midnight-then-toISOString pattern), C4 (no Feb‑29 year arithmetic), D1/D2/D4/D5 (no raw millisecond day-counting outside `weekKey`, no month-fraction math), F2/F5 (no "yesterday's report" job, no reminder-time-follows-the-user logic), G1/G2/G4 (no week-start-day or month-boundary code beyond what's covered above).