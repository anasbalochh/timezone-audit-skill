# What is wrong in clubdesk

The app is older than the skill. It also has mistakes with payments and races, which don't count here.

1. `lib/dates.js` **today**: the day in UTC, so a coupon ends some hours early or late for the club.
2. `classes/schedule.js` **createWeekly**: 7 × 24 hours, so classes move by an hour when the clocks change.
3. `classes/schedule.js` **createWeekly**: the offset is taken at the time on the wall read as UTC, wrong near a clock change.
4. `lib/dates.js` **addMonths**: 31 January plus a month is 3 March.
5. `billing/renew.js`: counts from the last date, so the day of the month never comes back.
6. `lib/dates.js` **ageOn**: years of 365 days let people in some days before they are 18.
7. `classes/schedule.js` **classesOn**: the day begins and ends in UTC, not at the club.
8. `classes/schedule.js` **classesOn**: the last second of the day is left out.
9. `migrations/001.sql`: `starts_at` is a `timestamp` without a zone.
10. `classes/schedule.js` **label**: written without `timeZone`.
11. `members/birthdays.js`: the day of the server, not of the club. Nobody born on 29 February in most years.
12. `jobs/reminders.js`: 2:30 at night doesn't exist on one day and comes twice on another.
13. `jobs/reminders.js`: looks for one exact minute, which a late tick can miss.
14. `members/crm.js`: `expires_in` in seconds is added to milliseconds.
15. `reports/revenue.js` **bookingsPerDay**: `date_trunc` uses the zone of the database session.
16. `reports/revenue.js` **weekKey**: not an ISO week.
