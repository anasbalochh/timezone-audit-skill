# parlo

An online language school. Teachers and students live in different countries. Node.js, Postgres, React for the pages.

- The server, the jobs and the database run in UTC.
- A teacher and a student each have a time zone (`Europe/Berlin`), which they can change in their settings. The school has one too, for its books.
- A weekly lesson stays at the same time on the teacher's clock all year.
- A lesson can be cancelled for free until the end of the day before, on the teacher's clock.
- A pack of lessons is valid for three months, up to and including the last day that the page shows.
- Members pay each month on the day of the month on which they joined, or on the last day if the month is shorter.
- A streak counts the days in a row with a lesson or an exercise, in the student's time zone. It is lost after a whole day without one.
- Students get a card on their birthday, every year.
- Teachers are paid for the hours that they really worked.
