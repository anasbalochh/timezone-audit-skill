# 39 questions

Answer each one with `PROBLEM`, `ok` or `n/a`, and a line in the code. The text after a question says what usually goes wrong.

## A. Which day is it?

1. **In whose time zone is "today"?** `toISOString().slice(0, 10)`, `CURRENT_DATE` and `date.today()` on a server give the day in UTC or of the server. For a user in New York that is tomorrow from 7 or 8 in the evening; in Tokyo it's yesterday until 9 in the morning.
2. **In whose time zone does a day start and end** when rows are chosen or counted by day? `setHours(0, 0, 0, 0)`, `startOfDay`, `date_trunc('day', …)`, `::date` and `DATE(…)` take the zone of the server or of the database session.
3. **Does a list by day use the same day everywhere:** in the filter, in the grouping, and in the label that is shown?
4. **Does the last moment belong to the day?** `23:59:59` leaves out a second, `<= '2026-01-31'` leaves out nearly the whole last day of a moment column. Safe is `>= start and < start of the next day`. Do two ranges that touch count the moment between them twice?
5. **"Yesterday", "tomorrow" and "last 7 days":** are they counted in days of the calendar? 24 hours before 23:30 on the day when the clocks go back is still the same day.

## B. Moments, days and times on the wall

1. **Is a day ever turned into a moment?** `new Date('2026-05-04')` is midnight in UTC, so west of London `getDate()` and `toLocaleDateString()` give 3 May. Birthdays, due dates and holidays suffer from this.
2. **And the other way: is a day made from local midnight and then sent as UTC?** `new Date(2026, 4, 4).toISOString()` is 3 May east of London. Date pickers do this.
3. **Is text without an offset read as the right zone?** `new Date('2026-05-04T09:00')` is local to the computer, `'2026-05-04'` is UTC. `datetime.fromisoformat` gives a naive value.
4. **Is an event in the future stored so that it survives a change of the rules or the clocks?** "9:00 in Berlin" needs `09:00` and `Europe/Berlin`. An offset such as `+01:00`, or a moment worked out for all weeks at once, isn't enough.
5. **Do the columns say what is meant?** `timestamp` without a zone in Postgres takes whatever the client sends. Do the driver and the session zone agree on it? `DATE` columns are turned into local midnight by some drivers (`pg` does).

## C. Adding

1. **Is a day 24 hours somewhere?** `+ 24 * 60 * 60 * 1000`, `timedelta` on UTC moments, `interval '24 hours'`. In the weeks with a clock change the 9:00 appointment moves to 8:00 or 10:00, and a loop over days shows one day twice or skips one.
2. **What is one month after 31 January?** `setMonth` gives 3 March. Libraries give 28 February.
3. **Does a repeated date drift?** If each date is counted from the last one, 31 January, 28 February, 28 March never comes back to 31. If it's counted from the day on which the job happened to run, it moves later each time. Count from the first date: `addMonths(first, n)`.
4. **What is one year after 29 February,** and does `replace(year=…)` or `new Date(y + 1, 1, 29)` give an error or 1 March? Is one of them the rule that people expect?
5. **Is something in the plan meant in hours after all?** A token for 24 hours, a limit per hour. There, days of the calendar are wrong.

## D. Counting

1. **Are days counted as days of the calendar?** `(b - a) / 86400000` gives 0.96 or 1.04 in a week with a clock change, and `Math.floor` makes that 0. From 23:00 to 01:00 is it 0 days, or "tomorrow"?
2. **Is `ceil`, `floor` or `round` right for a value that is a few hours off?** "3 days left" on a trial, late fees, nights of a hotel stay.
3. **Is age counted by the calendar?** Days divided by 365 or 365.25 is wrong around the birthday. Is it the birthday where the person is?
4. **Do months count the first and the last one as the page says?** Is a part of a month divided by the real number of its days, not by 30?
5. **How long was it, when the clocks changed in between?** A shift from 22:00 to 06:00 is 7 or 9 hours in that night. Subtracting times on the wall gives 8.

## E. When the clocks change

1. **What about a time that doesn't exist?** 02:30 on the night when the clocks go forward. What does the library make of it, and is it the same in the booking, the reminder and the calendar file?
2. **What about a time that comes twice?** 01:30 in New York on 1 November 2026, 02:30 in Berlin on 25 October. Are two bookings one? Are hours in a report or a unique key doubled, does a log go backwards?
3. **For which moment is the offset taken?** The offset of now, of the start of the series or of midnight, used for another day. Or the offset at a local time that was read as if it were UTC: right most of the year, wrong for some hours around the change.
4. **Is an offset fixed in the code or the profile?** `-05:00`, `'EST'`, a number of hours in the user table, `getTimezoneOffset()` saved at sign-up.
5. **Do jobs run at a time between 1 and 3 at night in a zone that changes its clocks?** They can run twice or not at all.

## F. Jobs and reminders

1. **In which zone does the schedule run,** and does its comment or its text promise another one? Most hosts run cron in UTC: "8 in the morning" is then an hour off for half of the year.
2. **Which day does the job work on?** A job at 00:05 UTC that makes the report for "yesterday", with users who still have yesterday evening. Is it one run for all zones?
3. **What if the job runs late, twice or not at all?** Does it look at exactly one day or hour (`= today`), so that a missed run is never made up for? Is the time of the run taken as the time of the data?
4. **Is a day missing in some months?** `0 0 31 * *`, or "customers whose billing day is today" when today is 28 February and their day is the 30th. And birthdays on 29 February.
5. **Is a reminder sent at a decent hour where the person is,** and moved if the event, or the zone of the user, changes?

## G. Weeks, months, years

1. **On which day does the week start,** for the people who read it? `getDay()` is 0 for Sunday, `weekday()` in Python 0 for Monday, `startOfWeek` in date-fns takes Sunday.
2. **What happens to `day - getDay() + 1` on a Sunday?** It's the Monday that follows, not the one before.
3. **Does the week number have its own year?** 1 January 2027 is in week 53 of 2026. `ceil(days / 7)` is no ISO week.
4. **Does the first day of the month belong to the right month** in the time zone of the business? The sales of 31 December in the evening end up in January.

## H. Reading and showing

1. **Is a time shown in a zone that the reader expects, and does the text say which?** `toLocaleString()` on a server or in a mail uses the zone of the server. Are server and browser different, so that React complains or the date jumps?
2. **Can the format be misread?** `mm` for the month, `hh` without am or pm, `YYYY` for `yyyy`, `04/05/2026`.
3. **Are seconds and milliseconds mixed up?** Unix time, `exp` in a JWT, `Date.now()`.
4. **Are dates compared or sorted as text?** Fine for `2026-05-04`. Not for `4/5/2026`, for different offsets, or for a mix of `Z` and `+02:00`.
5. **What do others get?** In a calendar file (`DTSTART` with a `TZID` or with `Z`, end day not included for whole days), in an API, in a CSV export: is the zone said, and is it true?

## Dates to try

| Moment | Why |
|---|---|
| 2026-06-16T03:30Z, America/New_York | 23:30 on the 15th there, already the 16th in UTC |
| 2026-06-15T22:30Z, Asia/Tokyo | morning of the 16th there, still the 15th in UTC |
| 2026-03-08T07:00Z, America/New_York | the clocks jump from 2:00 to 3:00; the day has 23 hours |
| 2026-11-01T06:00Z, America/New_York | 1:00 to 2:00 comes a second time; the day has 25 hours |
| 2026-03-29T01:00Z and 2026-10-25T01:00Z, Europe/Berlin | the same in Europe, on other days than in America |
| 31 January, 31 August | the next month is shorter |
| 29 February 2028, and 28 February 2027 | leap day, and birthdays that seem to be missing |
| 31 December 2026 and 1 January 2027 | week 53, and a year that ends at different moments |
| Sunday | the last day of the week for many, the first one for others |
| Asia/Kolkata, Australia/Lord_Howe | offsets of half an hour, a clock change of half an hour |
