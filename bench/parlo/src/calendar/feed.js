import { query } from '../lib/db.js'

const stamp = (moment) => moment.toISOString().replace(/[-:]|\.\d{3}/g, '')
const day = (text) => text.replaceAll('-', '')

/** One weekly lesson as a repeating event, for the calendar of the student. */
export const weeklyEvent = (lesson, weeks) => [
  'BEGIN:VEVENT',
  `UID:lesson-${lesson.id}@parlo.example`,
  `DTSTAMP:${stamp(new Date())}`,
  `DTSTART:${stamp(lesson.starts_at)}`,
  `DURATION:PT${lesson.minutes}M`,
  `RRULE:FREQ=WEEKLY;COUNT=${weeks}`,
  'SUMMARY:Language lesson',
  'END:VEVENT',
].join('\r\n')

export async function holidayEvents(teacherId) {
  const rows = await query('select * from holidays where teacher_id = $1 order by first_day', [teacherId])
  return rows.map(({ id, first_day, last_day }) => [
    'BEGIN:VEVENT',
    `UID:holiday-${id}@parlo.example`,
    `DTSTAMP:${stamp(new Date())}`,
    `DTSTART;VALUE=DATE:${day(first_day)}`,
    `DTEND;VALUE=DATE:${day(last_day)}`,
    'SUMMARY:On holiday',
    'END:VEVENT',
  ].join('\r\n')).join('\r\n')
}
