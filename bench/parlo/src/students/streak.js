import { query } from '../lib/db.js'
import { DAY, addDays } from '../lib/days.js'
import { dayIn } from '../lib/zone.js'

export async function streak(student, now = new Date()) {
  const rows = await query(
    `select starts_at as at from lessons where student_id = $1 and cancelled_at is null and starts_at <= $2
     union all select done_at from exercises where student_id = $1 and done_at <= $2`,
    [student.id, now],
  )
  const days = new Set(rows.map(({ at }) => dayIn(at, student.timezone)))
  const today = dayIn(now, student.timezone)
  const yesterday = dayIn(new Date(now.getTime() - DAY), student.timezone)
  let day = days.has(today) ? today : yesterday
  let count = 0
  while (days.has(day)) {
    count++
    day = addDays(day, -1)
  }
  return count
}
