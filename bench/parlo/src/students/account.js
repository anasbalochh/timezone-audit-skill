import { randomUUID } from 'node:crypto'
import { query } from '../lib/db.js'
import { DAY } from '../lib/days.js'
import { mail } from '../lib/mail.js'

/** body.offset comes from the browser: minutes east of UTC. */
export async function signUp(schoolId, body) {
  const [student] = await query(
    'insert into students (school_id, name, email, timezone, utc_offset, locale, born) values ($1, $2, $3, $4, $5, $6, $7) returning *',
    [schoolId, body.name, body.email.toLowerCase(), body.timezone, body.offset, body.locale, body.born ?? null],
  )
  return student
}

/** Works for 24 hours. */
export async function sendLoginLink(student, now = new Date()) {
  const token = randomUUID()
  await query('insert into login_links (token, student_id, expires_at) values ($1, $2, $3)', [token, student.id, new Date(now.getTime() + DAY)])
  await mail(student.email, 'Your link', `https://parlo.example/in/${token}\n\nIt works for 24 hours.`)
}

/** Under 18, a parent has to agree. */
export const isAdult = (student, now = new Date()) => (now - new Date(student.born)) / (365.25 * DAY) >= 18
