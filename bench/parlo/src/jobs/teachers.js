import { query } from '../lib/db.js'
import { mail } from '../lib/mail.js'
import { lessonsToday } from '../lessons/today.js'

export async function mailTeachers(now = new Date()) {
  for (const teacher of await query('select * from teachers')) {
    const lessons = await lessonsToday(teacher, now)
    if (lessons.length) await mail(teacher.email, `${lessons.length} lessons today`, lessons.map(({ time, student }) => `${time}  ${student}`).join('\n'))
  }
}
