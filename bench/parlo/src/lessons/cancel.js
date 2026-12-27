import { query } from '../lib/db.js'
import { DAY } from '../lib/days.js'

export async function cancelLesson(lessonId, now = new Date()) {
  const [lesson] = await query('select * from lessons where id = $1 and cancelled_at is null', [lessonId])
  if (!lesson || lesson.starts_at <= now) return null
  const free = lesson.starts_at.getTime() - now.getTime() >= DAY
  const fee = free ? 0 : 1500
  await query('update lessons set cancelled_at = $2, fee_cents = $3 where id = $1', [lessonId, now, fee])
  return { fee }
}
