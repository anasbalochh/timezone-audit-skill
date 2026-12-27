import { query } from '../lib/db.js'
import { mail } from '../lib/mail.js'
import { dayIn } from '../lib/zone.js'

export async function sendBirthdayCards(now = new Date()) {
  const today = dayIn(now, 'UTC').slice(5)
  const students = await query("select name, email from students where to_char(born, 'MM-DD') = $1", [today])
  for (const { name, email } of students) await mail(email, `Happy birthday, ${name}!`, 'A free lesson is waiting for you.')
}
