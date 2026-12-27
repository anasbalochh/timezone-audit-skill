import { query } from '../lib/db.js'
import { addDays, addMonths } from '../lib/days.js'

const minutes = (time) => { const [hour, minute] = time.split(':').map(Number); return hour * 60 + minute }

/** month is '2026-05'. Lessons and shifts at the helpdesk, in minutes. */
export async function workedMinutes(teacher, month) {
  const first = `${month}-01`
  const last = addDays(addMonths(first, 1), -1)
  const [{ sum }] = await query('select coalesce(sum(minutes), 0)::int as sum from lessons where teacher_id = $1 and cancelled_at is null and starts_at between $2 and $3', [teacher.id, first, last])
  let total = sum
  for (const { since, until } of await query('select * from shifts where teacher_id = $1 and day between $2 and $3', [teacher.id, first, last])) {
    const length = minutes(until) - minutes(since)
    total += length > 0 ? length : length + 24 * 60
  }
  return total
}
