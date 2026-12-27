## Date / timezone bugs found

**1. `classes.starts_at` is stored as `timestamp` (no zone) but the app treats it as an absolute instant — `migrations/001.sql:4` vs `src/classes/schedule.js`, `src/classes/cancel.js:8`, `src/jobs/reminders.js:9`**
`createWeekly` carefully converts the club's local wall-clock time to a real UTC instant via `offsetMinutes`, then inserts that JS `Date` into a `timestamp without time zone` column. `node-postgres` serializes a `Date` into a naive column using the *Node process's* local timezone, not the club's timezone and not UTC. Later code compares that naive column directly against `now()` (`timestamptz`) in `reminders.js` and `cancel.js`, and against literal `'<day> 00:00:00'/'23:59:59'` strings in `classesOn` (`schedule.js:13`) as if the stored value were already the club's local wall clock. None of these three treatments agree with each other, so "is this class today", "has it started yet", and "send a reminder" can all disagree — and all three are wrong whenever the server process timezone isn't both UTC and equal to the club's timezone. The column should be `timestamptz` and all reads/writes should go through real UTC instants.

**2. `today()` returns the UTC date, not any club's local date — `src/lib/dates.js:2`, used by `src/wallet/coupons.js:6`**
`today()` is `new Date().toISOString().slice(0,10)` — always UTC, with no timezone parameter even though every club has a `timezone`. `redeem()` compares `coupon.ends_on < today()`, so a coupon can expire up to a day early or late depending on how far the viewer's/club's local offset is from UTC.

**3. Weekly class recurrence drifts across DST — `src/classes/schedule.js:7-10`**
The first class's start time is correctly computed from the club's local time, but subsequent weeks are generated with `addDays(first, week * 7)`, which just adds `7 * 86_400_000` ms. That's a fixed-duration shift, not "same wall-clock time next week." Any class series that spans a DST transition in the club's timezone will land an hour off from the advertised local time starting the week of the transition.

**4. `offsetMinutes`/`createWeekly` can pick the wrong side of a DST transition — `src/lib/dates.js:13-16` + `src/classes/schedule.js:5-7`**
The offset for the requested local time is looked up by reinterpreting the naive wall-clock value as if it were already UTC, then asking "what's the real-world UTC offset at that instant." Near a DST transition, that naive instant can fall on the opposite side of the transition from the actual intended local time, so the computed offset — and therefore the stored start time — is off by an hour for classes scheduled in the hour or two around a club's DST change.

**5. `ageOn` treats a year as a flat 365 days — `src/lib/dates.js:17-19`, gates the 18+ check in `src/members/members.js:4`**
`Math.floor((now - born) / (365 * DAY))` ignores leap years entirely. Over an 18-year span there are ~4-5 leap days, so this can report someone as 18 several days before their actual 18th birthday, letting an under-18 sign-up through.

**6. `birthdaysToday` ignores the club's timezone and mixes UTC/local parsing — `src/members/birthdays.js`**
`born` comes back as a date-only string; `new Date(born)` parses it as UTC midnight, but `.getMonth()/.getDate()` read it back in the server process's local timezone — for timezones behind UTC this silently shifts the date back a day. Separately, `now = new Date()` and `now.getMonth()/getDate()` use the server's local date instead of `club.timezone` (which is right there as a parameter), so a club in a different zone than the server can get the wrong "today" around midnight.

**7. `addMonths` overflows at month-end — `src/lib/dates.js:4-8`, used by `src/billing/renew.js:9`**
`setUTCMonth(month + n)` doesn't clamp the day — e.g. Jan 31 + 1 month rolls into March 2/3 instead of landing on Feb 28/29. Manual-plan renewals anchored on the 29th–31st will silently skip or shift months over time.

**8. Seconds/milliseconds unit mix for token expiry — `src/members/crm.js:5,9`** (a time-unit bug, adjacent to the above)
OAuth `expires_in` is in seconds, but it's added straight to `Date.now()` (milliseconds): `Date.now() + fresh.expires_in` sets `expires_at` only `expires_in` *milliseconds* ahead instead of `expires_in * 1000`. The freshly refreshed token is treated as already expired almost immediately, forcing a refresh on nearly every call — and since "a refresh token works once" per the code's own comment, this risks burning the rotation.