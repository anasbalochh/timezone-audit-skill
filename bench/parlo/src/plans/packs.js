import { query } from '../lib/db.js'
import { addMonths } from '../lib/days.js'
import { dayIn } from '../lib/zone.js'

export const buyPack = (student, lessons, now = new Date()) =>
  query('insert into packs (student_id, lessons_left, expires_on) values ($1, $2, $3) returning *', [student.id, lessons, addMonths(dayIn(now, student.timezone), 3)])

export const isExpired = (pack, now = new Date()) => new Date(pack.expires_on) < now

export async function useLesson(packId, now = new Date()) {
  const [pack] = await query('select * from packs where id = $1', [packId])
  if (!pack || isExpired(pack, now)) return false
  const rows = await query('update packs set lessons_left = lessons_left - 1 where id = $1 and lessons_left > 0 returning id', [packId])
  return rows.length === 1
}
