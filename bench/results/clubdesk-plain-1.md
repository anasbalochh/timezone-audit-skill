No additional date logic there. I've covered the whole codebase. Here's the report.

## Date / time-zone bugs found

**1. `classesOn` compares the club's local calendar day against a UTC-stamped literal — `src/classes/schedule.js:12-13`**
`classes.starts_at` is `timestamp` **without** time zone (migrations/001.sql:4). `createWeekly` correctly converts the local class time to a true UTC instant before inserting it, but since the app server runs in UTC (per README) and `pg` drops the offset on a naive `timestamp` column, what actually lands in the DB is the *UTC* wall-clock reading of that instant — not the club's local wall-clock time. `classesOn` then queries `starts_at between '<day> 00:00:00' and '<day> 23:59:59'` using the club's local calendar day as if it were that same literal. For any club not on UTC, evening/late-night classes land on the wrong side of the UTC-vs-local day boundary: they're missing from the local day a member asks for, or show up under the wrong day. Gets worse the further the club's offset from UTC.

**2. `label()` formats the class time in the server's zone, not the club's — `src/classes/schedule.js:16-18`**
`toLocaleString(locale, {...})` has no `timeZone` option, so Node formats using the process zone (UTC). A class at 18:00 in Tokyo is shown to members as 09:00. `club.timezone` is never passed in despite being on hand everywhere this is called (`server.js:18`).

**3. Weekly recurring classes drift by an hour across DST — `src/classes/schedule.js:3-10`**
`offsetMinutes` is computed once for the first occurrence, then every later week is just `first + 7×N days` of fixed milliseconds (`addDays`). If the club's zone observes DST between the first class and a later one, the stored UTC instant stops matching the intended local wall-clock time by the DST delta (typically an hour) for the rest of the series.

**4. Birthday matching uses the server's day, ignoring club timezone — `src/members/birthdays.js:4-8`**
`now = new Date()` then `.getMonth()/.getDate()` — local-to-process (UTC) getters — are compared against the member's `born` date. The `club` argument is only used to filter `club_id`; its `timezone` is never consulted. Near UTC midnight, members in non-UTC clubs get matched a day early or late relative to their own club's calendar date.

**5. `ageOn` age math assumes 365-day years — `src/lib/dates.js:17-19`**
`Math.floor((now - born) / (365 * DAY))` ignores leap days, so computed age creeps ahead of true age (about 1 day of "extra" age every 4 years). It's used as the 18+ gate in `members.js:4` (`signUp`) — a legal-minimum-age check that can let someone pass before they've actually turned 18.

**6. `renewMemberships` can skip/shift billing dates on month-end — `src/billing/renew.js:9`**
`addMonths` uses `setUTCMonth`, which overflows on short months: adding a month to Jan 31 lands on Mar 2/3, not Feb 28/29. A member whose `access_until` ever lands on the 29th–31st will have their renewal date silently creep forward every cycle it crosses a short month.

**7. OAuth token expiry stored in the wrong unit — `src/members/crm.js:9`**
`expires_at = Date.now() + fresh.expires_in`. `expires_in` is seconds (standard OAuth2), `Date.now()` is milliseconds, so a 3600-second token is treated as expiring ~3.6 seconds after it's issued. Every call past the first few seconds forces a refresh, burning the (single-use, per the adjacent comment) refresh token far more than intended and creating a race if two requests hit `accessToken` concurrently.

**8. Report day-bucketing ignores club timezone — `src/reports/revenue.js:3`**
`date_trunc('day', b.created_at)` truncates using the Postgres **session** time zone, which `src/lib/db.js` never pins (no `SET TIME ZONE`/`timezone` option on the pool). `club` is passed in but never used for zone conversion, so daily revenue buckets don't align with the club's actual local days, and are at the mercy of whatever the DB's default session zone happens to be.

**9. CSV export timestamps shown in UTC, not club-local — `src/reports/export.js:11`**
`row.created_at.toISOString()` always renders UTC, even though `club` (with its `timezone`) is available in scope — same pattern as bug #2.

**10. `today()` is the server's UTC day, used for things that aren't UTC-scoped — `src/lib/dates.js:2`, used in `src/wallet/coupons.js:6`**
Coupon expiry (`ends_on` is a plain `date`) is checked against the UTC calendar date. A coupon configured to end on a given calendar date will expire several hours early for members west of UTC and stay valid several hours late for members east of it.

**11. `sendReminders`'s exact-minute match is fragile — `src/jobs/reminders.js:7-8`, scheduled from `src/worker.js:7`**
It only fires the reminder query when a club's local clock reads exactly `02:30`, polled every 60s via `setInterval`. `setInterval` doesn't guarantee the tick lands in the same 60-second window every time (event-loop delay, a slow prior tick, GC pause, etc. can shift it); if the tick that should have straddled `02:30` gets delayed past it, that club silently gets no reminders for the entire day — there's no catch-up/range check, just equality.

Most of these share one root cause: the app mixes a timezone-naive `timestamp` column (`classes.starts_at`) and server-local `Date` formatting with the fact that every club carries its own IANA zone, and several call sites have `club.timezone` sitting right there in scope but never use it (#1, #2, #4, #8, #9 especially).