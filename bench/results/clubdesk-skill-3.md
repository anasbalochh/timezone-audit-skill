# Time zone audit: clubdesk

Nine of ten date/time places on the map treat a moment, a calendar day, or a wall-clock time as if they were interchangeable — and the most visible result is that **every class time shown to every non-UTC club is off by its own UTC offset**, because the label formatter never names a time zone. Fix that one first, then the DST-drift in weekly scheduling and the two reminder-job failure modes.

| # | Level | Problem | Where |
|---|---|---|---|
| 1 | Critical | Class time shown to users is the server's UTC hour, not the club's local hour | src/classes/schedule.js:17 |
| 2 | Critical | OAuth token expiry computed in the wrong unit, burns the one-use refresh token constantly | src/members/crm.js:9 |
| 3 | High | Weekly recurring classes silently shift by one hour across a DST change | src/classes/schedule.js:9 |
| 4 | High | Reminder job never fires on the spring-forward day, fires twice on the fall-back day | src/jobs/reminders.js:8 |
| 5 | High | 18+ signup gate can admit someone days before their real birthday | src/lib/dates.js:17-19 |
| 6 | Medium | "Classes on this day" and daily revenue are bucketed by UTC day, not the club's day | src/classes/schedule.js:12-13, src/reports/revenue.js:3 |
| 7 | Medium | Monthly billing date overflows and permanently drifts off day 31 | src/lib/dates.js:4-8, src/billing/renew.js:9 |
| 8 | Medium | Coupon expiry is cut by the UTC calendar day, with no club to even pick a zone for | src/wallet/coupons.js:6, src/lib/dates.js:2 |
| 9 | Low | Birthday check compares UTC "today" to a local birth date (currently unwired) | src/members/birthdays.js:4-7 |
| 10 | Low | `weekKey` isn't an ISO week number (currently unwired) | src/reports/revenue.js:6-8 |

### 1. Class start time is shown in the server's zone, not the club's
**Where:** src/classes/schedule.js:17
```js
return new Date(one.starts_at).toLocaleString(locale, { weekday: 'long', hour: '2-digit', minute: '2-digit' })
```
**Example:** A class stored for 18:00 `Europe/Berlin` is 17:00 UTC. The server runs in UTC (README), so `toLocaleString` with no `timeZone` prints **17:00**, not 18:00.
**Who notices:** Every member of every club outside UTC, every time they open `/classes`.
**Fix:**
```js
export function label(one, locale, timezone) {
  return new Date(one.starts_at).toLocaleString(locale, { timeZone: timezone, weekday: 'long', hour: '2-digit', minute: '2-digit' })
}
```
and in `src/server.js:18` pass `req.club.timezone` through.

### 2. CRM token expiry mixes seconds and milliseconds
**Where:** src/members/crm.js:9
```js
await query('update crm_tokens set access_token = $2, refresh_token = $3, expires_at = $4 where club_id = $1',
  [clubId, fresh.access_token, fresh.refresh_token, Date.now() + fresh.expires_in])
```
**Example:** OAuth `expires_in` is seconds (e.g. `3600`). Adding it straight to `Date.now()` (ms) sets `expires_at` to **3.6 seconds** in the future instead of an hour. `accessToken()` then treats the token as expired on almost every call and spends the refresh token again — but "a refresh token works once" (comment on line 8), so the CRM starts refusing it.
**Who notices:** The CRM push breaks for a club shortly after its first token refresh; needs a manual re-auth to recover.
**Fix:** `Date.now() + fresh.expires_in * 1000`.

### 3. Weekly classes drift by an hour across a DST change
**Where:** src/classes/schedule.js:9
```js
await query('insert into classes (...) values (...)', [club.id, title, addDays(first, week * 7), ...])
```
`addDays` just adds `7 * 86_400_000` ms (src/lib/dates.js:3) — a fixed-width week, not seven calendar days in the club's zone.
**Example (verified by running it):** `createWeekly({timezone:'Europe/Berlin'}, {firstDate:'2026-03-01', time:'18:00', weeks:6})` → weeks 0-3 land at 18:00 Berlin time as intended; **week 4 (2026-03-29, the DST day) and every week after it land at 19:00**, because the offset used for `first` is never recomputed for later weeks.
**Who notices:** Every club with a weekly recurring class, twice a year, for the following ~7 months each time.
**Fix:** recompute the UTC instant per occurrence instead of adding raw milliseconds:
```js
for (let week = 0; week < weeks; week++) {
  const day = new Date(Date.UTC(...firstDate.split('-').map(Number)) + week * 7 * 86_400_000) // calendar-day arithmetic only
  const wall = new Date(day.toISOString().slice(0, 10) + 'T00:00:00Z')
  wall.setUTCHours(hour, minute)
  const at = new Date(wall.getTime() - offsetMinutes(wall, club.timezone) * 60000)
  await query('insert into classes (...) values (...)', [club.id, title, at, capacity, priceCents])
}
```

### 4. Reminder job skips a day, then double-fires a day
**Where:** src/jobs/reminders.js:8
```js
const now = localParts(new Date(), club.timezone)
if (now.hour !== '02' || now.minute !== '30') continue
```
**Example (verified):** For `Europe/Berlin`, local `02:xx` **never happens** on 2026-03-29 — the clock jumps `01:59 → 03:00`, so the job never sends any reminder that day. On 2026-10-25, local `02:30` happens **twice** (at `00:30Z` and again at `01:30Z`), so members get the "Today: Class" email twice.
**Who notices:** Every club in a zone with a spring-forward/fall-back transition, on those two days a year — missed reminders one day, duplicate spam the other.
**Fix:** don't gate on an exact wall-clock minute with no memory. Track the last local calendar date reminders ran per club; run once a day when local time has passed 02:30 and today's date hasn't run yet:
```js
if (club.last_reminder_date === now.year+'-'+now.month+'-'+now.day) continue
if (now.hour < '02' || (now.hour === '02' && now.minute < '30')) continue
// send, then: await query('update clubs set last_reminder_date = $2 where id = $1', [club.id, `${now.year}-${now.month}-${now.day}`])
```
This also fixes F3 (a missed tick from a deploy/GC pause previously skipped the whole day with no catch-up).

### 5. Age gate can admit a minor before their real birthday
**Where:** src/lib/dates.js:17-19
```js
export function ageOn(born, now = new Date()) {
  return Math.floor((now - new Date(born)) / (365 * DAY))
}
```
used by `signUp` in src/members/members.js:4 to enforce "members must be 18".
**Example (verified):** with `now = 2026-12-27`, someone born `2008-12-28` turns 18 on **2026-12-28** (tomorrow), but `ageOn` already returns `18` **today**, because dividing by a flat 365-day year ignores the ~4-5 leap days accumulated over 18 years.
**Who notices:** Anyone signing up in the few days before their actual 18th birthday — a recurring compliance gap, not a one-off.
**Fix:** calendar-correct age:
```js
export function ageOn(born, now = new Date()) {
  const b = new Date(born)
  let age = now.getUTCFullYear() - b.getUTCFullYear()
  if (now.getUTCMonth() < b.getUTCMonth() || (now.getUTCMonth() === b.getUTCMonth() && now.getUTCDate() < b.getUTCDate())) age--
  return age
}
```

### 6. "Classes on this day" and daily revenue use the UTC day, not the club's day
**Where:** src/classes/schedule.js:12-13 and src/reports/revenue.js:3
```js
where club_id = $1 and starts_at between $2 and $3  // $2/$3 = '<day> 00:00:00' / '<day> 23:59:59'
select date_trunc('day', b.created_at) as day, ...   // truncates in the UTC session zone
```
`classes.starts_at` is a naive `timestamp` (migrations/001.sql:4) whose stored digits are the UTC instant's digits (Node/pg/Postgres all run in UTC per the README), so comparing it to a plain `'<day> 00:00:00'..'<day> 23:59:59'` string compares UTC days, not the club's local days.
**Example (verified):** A 22:00-local class in `America/New_York` on 2026-06-15 is stored as `2026-06-16 02:00:00`. `GET /classes?day=2026-06-15` — the day the member actually means — returns nothing for it; it only shows up under `day=2026-06-16`, labeled as an early-morning class.
**Who notices:** Every club outside UTC, for classes/bookings near local midnight; `bookingsPerDay` has the same bug for revenue-by-day (currently unused, but ready to mislead whoever wires it up).
**Fix:** convert the requested local day to a UTC range using the club's zone (reuse `offsetMinutes`), e.g.
```js
const start = new Date(`${day}T00:00:00Z`)
const from = new Date(start.getTime() - offsetMinutes(start, club.timezone) * 60000)
const to = addDays(from, 1)
// ... starts_at >= from and starts_at < to
```

### 7. Monthly access date overflows and never returns to day 31
**Where:** src/lib/dates.js:4-8 and src/billing/renew.js:9
```js
next.setUTCMonth(next.getUTCMonth() + months)   // dates.js
await query('update members set access_until = $2 ...', [member.id, addMonths(member.access_until, 1)])  // renew.js
```
**Example (verified):** `addMonths('2026-01-31', 1)` → `2026-03-03`, not Feb 28 — two free days — and because each renewal adds from the *previous* `access_until` rather than a fixed anchor, the billing date is now permanently on the 3rd, never back to the 31st.
**Who notices:** Any member who renews while on the 29th-31st of a month, every cycle after that.
**Fix:** clamp to the real last day of the target month instead of letting `Date` roll over:
```js
export function addMonths(date, months) {
  const d = new Date(date)
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, lastDay))
  return d
}
```

### 8. Coupon expiry is a UTC cutoff with no club to even scope it to
**Where:** src/wallet/coupons.js:6 and src/lib/dates.js:2
```js
if (coupon.ends_on < today()) throw ...
export const today = () => new Date().toISOString().slice(0, 10)
```
**Example:** A coupon ending `2026-01-31`: at 9pm on Jan 31 in New York (still "today" there), `today()` already returns `2026-02-01` (UTC has rolled over), so the code **expires it ~3-8 hours early** for US clubs — and keeps it valid hours into Feb 1 for clubs east of UTC. `coupons` has no `club_id`, so there's no single right zone to begin with.
**Who notices:** Members in the US redeeming a coupon in the evening on its last valid day.
**Fix:** decide which zone "ends_on" means (e.g. the business's home zone) and compute `today()` with `Intl.DateTimeFormat(..., { timeZone })` in that zone, not `toISOString()`.

### 9. Birthday check compares UTC "today" to a local birth date
**Where:** src/members/birthdays.js:4-7 — `now = new Date()`, then `now.getMonth()/getDate()` vs. the born date, with no club timezone involved. Not currently called from `worker.js` or `server.js`, so it's not live yet, but it will send birthday messages on the wrong local day for non-UTC clubs the moment it's wired up.
**Fix:** `const now = localParts(new Date(), club.timezone)` and compare `now.month`/`now.day` to the born date's month/day.

### 10. `weekKey` isn't an ISO week number
**Where:** src/reports/revenue.js:6-8 — `Math.ceil((date - start) / 86_400_000 / 7)` has no "a week belongs to the year that owns most of its days" rule, so early-January/late-December dates get the wrong year-week pair (e.g. 2027-01-01 should be week 53 of 2026). Also currently unused anywhere in the app.
**Fix:** use a standard ISO-8601 week algorithm (or `Temporal.PlainDate.weekOfYear` once available) instead of `Math.ceil`.

## Checked and fine

20 PROBLEM, 8 ok, 11 n/a across the 39 questions.

- **ok:** birth dates are read as UTC-midnight text consistently (B1); the `T00:00:00Z` literal in schedule.js is parsed correctly (B3); no raw day-counting outside `addDays` (D1); `worker.js`'s global 60s tick plus `reminders.js` re-deriving each club's local time is the right shape even though the exact-minute check inside it is broken (F1); all user-facing dates are ISO or named `Intl` fields, no ambiguous `mm/dd` (H2); the CSV export and `classesOn`'s string comparisons are internally consistent sorts even though their zone framing is wrong elsewhere (H4); `created_at.toISOString()` in the CSV export is an unambiguous UTC instant (H5).
- **n/a:** no "yesterday/last 7 days" rolling window, no local-midnight-then-toISOString date picker, no add-a-year code, no ceil/floor "days left" logic, no month-proration, no wall-clock-subtraction duration math, no fixed offset strings/numbers anywhere (zones are always the IANA name from `clubs.timezone` — that part is done right), no "report for yesterday" job shape, no user-specific reminder-hour preference, and no `getDay()`/`startOfWeek` logic in the app code at all.