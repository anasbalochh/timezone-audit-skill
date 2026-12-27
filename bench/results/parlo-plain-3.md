## Date/Time Code Audit — parlo

Scope: `src/lib/days.js`, `src/lib/zone.js`, everything under `jobs/`, `lessons/`, `plans/`, `reports/`, `calendar/`, `students/`, plus `pages/Profile.jsx`. Found 11 issues, ranked roughly by impact.

**1. OAuth token expiry stored in the wrong unit — `src/calendar/sync.js:8-9`**
```js
const { access_token, expires_in } = await answer.json() // expires_in: 3600
await query('update teachers set ... calendar_expires = $3 ...', [..., Date.now() + expires_in])
```
`expires_in` is seconds (per the comment itself), but it's added to `Date.now()` (ms) unconverted. A token documented to live 3600s is recorded as expiring 3.6 seconds after issuance, so `calendarToken` refetches a fresh token almost every call. Fix: `Date.now() + expires_in * 1000`.

**2. Pack expiry mixes local-zone dates with UTC-instant comparison — `src/plans/packs.js:6,8`, `src/pages/Profile.jsx:7`**
`buyPack` computes `expires_on` as `addMonths(dayIn(now, student.timezone), 3)` — a calendar date in the student's zone. But `isExpired` does `new Date(pack.expires_on) < now`, and `new Date('YYYY-MM-DD')` parses as UTC midnight. For a student east of UTC, the pack goes "expired" hours before their local day even ends; west of UTC, it can cut off up to ~16 hours of their last valid day early. `Profile.jsx` repeats the same mismatch for the "days left" countdown shown in the browser's own offset.

**3. Age check uses an average-year approximation instead of calendar dates — `src/students/account.js:23`**
```js
export const isAdult = (student, now = new Date()) => (now - new Date(student.born)) / (365.25 * DAY) >= 18
```
This is the parental-consent gate ("Under 18, a parent has to agree"), but `365.25*DAY` is only an average; the actual elapsed days to an 18th birthday is 6574 or 6575 depending on leap-day distribution, while the threshold sits at 6574.5. Students can be flagged as still-minor on their actual 18th birthday, or treated as adult up to a day early. Should compare year/month/day directly.

**4. Cron comment vs. actual timezone — `src/jobs/schedule.js:15-16`**
```js
// The plan of the day, at 8 in the morning in Berlin
cron.schedule('0 7 * * 1-5', () => mailTeachers())
```
No `timezone` option is passed (contrast with `closeDay` right below it, which explicitly sets `{ timezone: 'Europe/Berlin' }`). This job runs at a fixed server-local hour, so it only matches "8am Berlin" during one half of the year and drifts an hour across each DST transition.

**5. `remindOfStreaks` uses a stale offset instead of the IANA zone — `src/jobs/reminders.js:22-26`**
`remindOfLessons` (just above it) correctly uses `wall(now, student.timezone)`. `remindOfStreaks` instead does:
```js
const hour = new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()
```
`utc_offset` is captured once at signup from the browser (`students/account.js:7-11`) and never updated. For any student whose zone observes DST, this drifts an hour for half the year, so the "20:00 local" streak check fires at the wrong real local hour.

**6. Birthday job uses UTC "today," not the student's local date — `src/jobs/birthdays.js:5-9`**
```js
const today = dayIn(now, 'UTC').slice(5)
```
Unlike the reminder jobs, which evaluate per-student timezone, this picks one global UTC calendar day for everyone. Students far from UTC can get their card a day early or late relative to their own local birthday.

**7. ISO week label uses the wrong year — `src/lib/days.js:19-23`**
```js
export function weekName(day) {
  const thursday = addDays(day, 4 - (utc(day).getUTCDay() || 7))
  const week = Math.floor(daysBetween(`${thursday.slice(0, 4)}-01-01`, thursday) / 7) + 1
  return `${day.slice(0, 4)}-W${String(week).padStart(2, '0')}`
}
```
The week *number* is correctly computed from the Thursday's year, but the returned label's year comes from `day` instead. Example: `weekName('2025-12-29')` (a Monday) computes week 1 correctly via the Thursday `2026-01-01`, but returns `"2025-W01"` instead of the correct `"2026-W01"`. This feeds `reports/money.js` `thisWeek()`, so year-boundary weekly reports get mislabeled.

**8. Holiday all-day events are missing their last day — `src/calendar/feed.js:18-29`**
```js
`DTEND;VALUE=DATE:${day(last_day)}`
```
iCalendar all-day `DTEND` is exclusive. `holidays.last_day` is the last day of the holiday *inclusive*, so it needs `addDays(last_day, 1)` before formatting. As written, calendar apps (Google/Outlook/Apple) will render the holiday block as ending one day earlier than intended.

**9. Birthday on Feb 29 — `src/jobs/birthdays.js`**
`to_char(born, 'MM-DD') = today` means students born on a leap day only ever match in leap years — no Feb 28/Mar 1 fallback in common years, so they get wished happy birthday roughly once every 4 years.

**10. `student.born` renders a day early in western timezones — `src/pages/Profile.jsx:13`**
```js
new Date(student.born).toLocaleDateString(student.locale, {...})
```
`born` is a DATE (`'YYYY-MM-DD'`), parsed as UTC midnight, then formatted with the browser's local zone implicitly. In any negative-UTC-offset browser, this shows the birthday one calendar day earlier than stored (the classic `new Date('YYYY-MM-DD')` pitfall). `created_at` right below it is a real `timestamptz`, so that one's fine — only the date-only field is affected.

**11. `toMoment`/`offsetAt` single-pass DST approximation — `src/lib/zone.js:16-25`**
The offset used to convert a wall-clock day/time to an instant is computed from a *guess* instant, not iterated to convergence. For wall times that fall inside a DST transition hour (nonexistent on "spring forward," ambiguous on "fall back") in a given zone, this can resolve to the wrong UTC instant by exactly the DST delta. Lower risk in practice since default opening hours (09:00/18:00) rarely coincide with transition hours, but it's a latent correctness gap anywhere `toMoment` is used near a transition.

---
Most actionable first: **#1** (token caching effectively broken), **#2/#3** (money/legal-adjacent correctness), **#4/#5/#6** (DST/timezone drift bugs with a clean fix of "always pass the IANA zone through"), then the smaller labeling/off-by-one issues (**#7, #8, #10**).