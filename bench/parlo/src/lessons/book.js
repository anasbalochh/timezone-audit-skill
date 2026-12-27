import { query } from '../lib/db.js'
import { DAY } from '../lib/days.js'
import { toMoment } from '../lib/zone.js'

const STEP = 30 * 60 * 1000

/** Every half hour in which the teacher works on this day and has no lesson. */
export async function freeSlots(teacher, day) {
  const from = toMoment(day, teacher.opens, teacher.timezone)
  const to = toMoment(day, teacher.closes, teacher.timezone)
  const taken = await query('select starts_at from lessons where teacher_id = $1 and starts_at >= $2 and starts_at < $3 and cancelled_at is null', [teacher.id, from, to])
  const busy = new Set(taken.map(({ starts_at }) => starts_at.getTime()))
  const slots = []
  for (let at = from.getTime(); at < to.getTime(); at += STEP) if (!busy.has(at)) slots.push(new Date(at))
  return slots
}

/** The same lesson each week. */
export async function bookWeekly(teacher, studentId, firstDay, time, weeks) {
  const first = toMoment(firstDay, time, teacher.timezone)
  for (let week = 0; week < weeks; week++) {
    await query('insert into lessons (teacher_id, student_id, starts_at) values ($1, $2, $3)', [teacher.id, studentId, new Date(first.getTime() + week * 7 * DAY)])
  }
}
