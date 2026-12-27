# What is wrong in parlo

Written before the first run. The agents never saw it.

1. `lib/zone.js` **toMoment**: takes the offset at the wrong moment, the time on the wall read as UTC. An hour off for a few hours around each clock change: 1:00 to 2:00 in Berlin, 3:00 to 7:00 in New York in spring.
2. `lib/days.js` **weekStart**: on a Sunday it gives the Monday that follows. "This week" is empty then.
3. `lib/days.js` **weekName**: the right week with the wrong year around New Year: 1 January 2027 is `2027-W53`, right is `2026-W53`.
4. `lessons/book.js` **bookWeekly**: adds 7 × 24 hours, so the lessons after a clock change are an hour early or late.
5. `lessons/cancel.js`: 24 hours before the start, not the end of the day before as promised.
6. `lessons/today.js`: `starts_at::date` is the day in UTC, compared with the day of the teacher. Early or late lessons are missing or belong to another day.
7. `plans/packs.js` **isExpired**: expired since midnight UTC at the start of the last day, which is promised to count.
8. `plans/members.js` **renewMembers**: the next date is counted from the last one: 31, 28, 28, 28.
9. `plans/members.js` **renewMembers**: `next_on = today`. If the job fails on one day, or one charge fails, those members never pay again.
10. `jobs/birthdays.js`: born on 29 February, a card only every fourth year.
11. `students/account.js` **isAdult**: 365.25 days are off by a day around the 18th birthday.
12. `students/streak.js`: yesterday is 24 hours ago. On the day when the clocks go back, after 23:00, that is still today, and the streak shows 0.
13. `jobs/reminders.js` **remindOfLessons**: the time is written without `timeZone`, so in UTC, and without saying so.
14. `jobs/reminders.js` **remindOfStreaks**: uses the offset saved at sign-up. Wrong for half of the year, and after moving.
15. `jobs/schedule.js`: 7:00 UTC is 9:00 in Berlin in summer, not 8:00.
16. `jobs/schedule.js`: 2:30 in Berlin doesn't exist on one night and comes twice on another.
17. `reports/money.js` **moneyByDay**: `paid_at` is a `timestamp` without zone, in UTC. `at time zone` then goes in the wrong direction, so the day is off by twice as much as without it.
18. `reports/pay.js`: `starts_at between '2026-05-01' and '2026-05-31'` ends at the start of the last day, so the lessons of the 31st are never paid. (The month is also that of UTC, which belongs to the same line.)
19. `reports/pay.js`: the length of a night shift is counted on the wall. In the night of a clock change it is an hour more or less.
20. `calendar/feed.js` **weeklyEvent**: a repeating event that starts in UTC moves by an hour for people whose clocks change. It needs `TZID`.
21. `calendar/feed.js` **holidayEvents**: `DTEND` is the first day after the event, so the last day of the holiday is missing.
22. `calendar/sync.js`: `expires_in` is in seconds and is added to milliseconds. The token counts as expired after 3.6 seconds.
23. `pages/Profile.jsx`: a birthday goes through `new Date('2008-05-04')` and is a day too early in America.
24. `pages/Profile.jsx`: the days left mix midnight UTC with the moment now and round down: "0 more days" on the day before the last one, "-1" on the last day.

## Looks wrong, but is fine

- `lib/days.js`: `addDays` and `daysBetween` count in steps of 24 hours, but on midnights in UTC, where every day has them.
- `lib/days.js`: `toISOString().slice(0, 10)` is used on those midnights only.
- `students/account.js`: the login link works for 24 hours, as the mail says.
- `lessons/book.js` **freeSlots**: steps of 30 minutes between two moments.
- `plans/packs.js`: three months after 30 November is 28 February, and `addMonths` does that.

## Known, but not counted

- Birthday cards and renewals use the day in UTC at 6:00 and 9:00. For most students that is the right day; in America it's early in the morning or still the evening before.
- `created_at` is shown in the time zone of the browser, not of the profile.
- `closeDay` runs for all schools at one time.
- `addMonths` is right for the first renewal in `join`.
- `isExpired` doesn't know the student's time zone either. That belongs to 7.
