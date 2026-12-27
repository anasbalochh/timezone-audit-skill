import { query } from '../lib/db.js'
import { dayIn, wall } from '../lib/zone.js'

/** The page on which a teacher starts the day. */
export async function lessonsToday(teacher, now = new Date()) {
  const rows = await query(
    `select l.*, s.name as student from lessons l join students s on s.id = l.student_id
      where l.teacher_id = $1 and l.starts_at::date = $2 and l.cancelled_at is null order by l.starts_at`,
    [teacher.id, dayIn(now, teacher.timezone)],
  )
  return rows.map((lesson) => ({ student: lesson.student, time: wall(lesson.starts_at, teacher.timezone).time, minutes: lesson.minutes }))
}
