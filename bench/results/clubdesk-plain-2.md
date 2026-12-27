## Date / Time Zone Bugs Found

**1. `classes.starts_at` is `timestamp` instead of `timestamptz` — the root bug** (`migrations/001.sql:4`)
Every other instant column in the schema (`members.access_until`, `orders.*`, `jobs.run_at`, `stripe_events.received_at`) is `timestamptz`. `classes.starts_at` alone is tz-naive, even though `createWeekly` (`src/classes/schedule.js:3-11`) does careful per-club offset math to compute the correct UTC instant before inserting it. The `pg` driver serializes a JS `Date` into a tz-naive column using the **Node process's local time zone** (not UTC, not the club's zone), so the digits actually written to the DB depend on the server's `TZ` env var and generally won't match either the UTC instant or the club's wall-clock time. Every downstream consumer inherits the corruption:
- `classesOn` (`schedule.js:12-15`) compares against plain `'YYYY-MM-DD 00:00:00'`/`'23:59:59'` strings with no tz awareness.
- `label` (`schedule.js:16-18`) does `new Date(one.starts_at).toLocaleString(...)`, parsing the ambiguous string as local-to-the-server time again.
- `cancel` (`src/classes/cancel.js:8`) compares `booking.starts_at < new Date()` directly, so the "class has started" cutoff is off by the club's UTC offset.
- `sendReminders`'s SQL (`src/jobs/reminders.js:9`) relies on Postgres implicitly casting the naive column to `timestamptz` using the session's timezone — a third, independent assumption about what zone the stored value is "in".
Fix: make `starts_at` `timestamptz` and stop doing manual offset math on insert (just store the correct UTC instant and let Postgres own the tz tag).

**2. `ageOn` ages people up early by ignoring leap years** (`src/lib/dates.js:17-19`)
```js
export function ageOn(born, now = new Date()) {
  return Math.floor((now - new Date(born)) / (365 * DAY))
}
```
Dividing elapsed milliseconds by a flat 365-day year means accumulated leap days get silently absorbed into the "current" year once they exceed... actually the reverse: since real elapsed days = `years*365 + leapDaysSoFar`, dividing by 365 gives `years + leapDaysSoFar/365`, which still floors to `years` on the real birthday — but it also floors to `years+1`'s *predecessor* math wrong in the other direction: for someone roughly `L` leap days short of their birthday (`L` = leap days accumulated in their lifetime so far, e.g. ~10 for a 40-year-old), `ageOn` reports the *next* age up to `L` days **before** the actual birthday. Concretely, used in the 18+ gate in `src/members/members.js:4` (`if (ageOn(born) < 18) throw ...`), a 17-year-old can sign up a few days before actually turning 18. Fix: compare calendar year/month/day directly instead of dividing by a constant.

**3. `birthdaysToday` ignores the club's time zone and the UTC/local date-string trap** (`src/members/birthdays.js:2-9`)
```js
const now = new Date()
const date = new Date(born)   // born is 'YYYY-MM-DD' text — parsed as UTC midnight
return date.getMonth() === now.getMonth() && date.getDate() === now.getDate()  // local getters
```
Two bugs stacked: (a) `club` is accepted as a parameter but never used — "today" is always the server's local date, not the club's, unlike `reminders.js` which correctly uses `localParts(date, club.timezone)`; (b) `new Date('1990-05-14')` parses as UTC midnight, but `.getMonth()`/`.getDate()` read it back using the **server's local** time zone. In any zone behind UTC (e.g. US zones), that shifts the birth date back by one calendar day, so members born on the 14th show up as having a birthday on the 13th (or never match on the real day).

**4. `coupons.redeem` expires coupons on the UTC calendar day, not any real local day** (`src/wallet/coupons.js:2-6`, `src/lib/dates.js:2`)
`today()` is `new Date().toISOString().slice(0, 10)` — always UTC's current date — compared against the `ends_on` date. There's no club context in `redeem` at all, so a coupon advertised as valid "through March 31" expires up to 12+ hours early for users ahead of UTC and lives up to 12+ hours longer for users behind UTC.

**5. `addMonths` overflows across short months** (`src/lib/dates.js:4-8`)
`setUTCMonth(next.getUTCMonth() + months)` on a Jan 31 date rolls into March (Feb 31 doesn't exist → overflows to Mar 2/3). Used by `renewMemberships` (`src/billing/renew.js:9`) for monthly billing — a member who signed up on the 31st gets their `access_until` renewal date drifting forward every cycle that touches a short month.

**6. CRM token `expires_at` mixes seconds and milliseconds** (`src/members/crm.js:9`)
```js
expires_at = Date.now() + fresh.expires_in
```
`Date.now()` is milliseconds, but OAuth `expires_in` is seconds. This should be `Date.now() + fresh.expires_in * 1000`. As written, a token with `expires_in: 3600` is treated as expiring ~3.6 seconds after refresh instead of an hour — combined with the comment that "a refresh token works once," this will burn through refresh tokens and break CRM sync almost immediately after each refresh.

### Lower-severity / worth a look
- `sendReminders` (`src/jobs/reminders.js:7-8`) fires only in the exact minute a club's local clock reads `02:30`; any delay (GC pause, deploy, slow prior tick) that causes the 60s `setInterval` in `src/worker.js:7` to skip that minute means that club gets **no reminders for the entire day**, with no catch-up logic.