import { query } from '../lib/db.js'
import { mail, push } from '../lib/mail.js'
import { addDays } from '../lib/days.js'
import { dayIn, toMoment, wall } from '../lib/zone.js'
import { streak } from '../students/streak.js'

/** At 18:00 on the clock of the student: the lessons of tomorrow. */
export async function remindOfLessons(now = new Date()) {
  for (const student of await query('select * from students')) {
    if (!wall(now, student.timezone).time.startsWith('18:')) continue
    const tomorrow = addDays(dayIn(now, student.timezone), 1)
    const from = toMoment(tomorrow, '00:00', student.timezone)
    const to = toMoment(addDays(tomorrow, 1), '00:00', student.timezone)
    const lessons = await query('select * from lessons where student_id = $1 and starts_at >= $2 and starts_at < $3 and cancelled_at is null order by starts_at', [student.id, from, to])
    if (!lessons.length) continue
    const lines = lessons.map(({ starts_at }) => `- ${starts_at.toLocaleString(student.locale, { weekday: 'long', hour: '2-digit', minute: '2-digit' })}`)
    await mail(student.email, 'Your lessons tomorrow', `Hello ${student.name},\n\n${lines.join('\n')}\n\nSee you!`)
  }
}

/** At 20:00 on the clock of the student, if the streak would end today. */
export async function remindOfStreaks(now = new Date()) {
  for (const student of await query('select * from students where push_token is not null')) {
    const hour = new Date(now.getTime() + student.utc_offset * 60_000).getUTCHours()
    if (hour !== 20) continue
    const [done] = await query('select 1 from exercises where student_id = $1 and done_at >= $2 limit 1', [student.id, toMoment(dayIn(now, student.timezone), '00:00', student.timezone)])
    const days = await streak(student, now)
    if (!done && days > 0) await push(student.push_token, `${days} days in a row. Five minutes are enough to keep it!`)
  }
}
