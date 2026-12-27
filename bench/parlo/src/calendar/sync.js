import { query } from '../lib/db.js'

/** The access token for the calendar of the teacher. */
export async function calendarToken(teacher) {
  if (Number(teacher.calendar_expires) > Date.now()) return teacher.calendar_access
  const answer = await fetch('https://calendar.example/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: teacher.calendar_refresh }) })
  if (!answer.ok) throw new Error(`Calendar of teacher ${teacher.id}: ${answer.status}`)
  const { access_token, expires_in } = await answer.json() // expires_in: 3600
  await query('update teachers set calendar_access = $2, calendar_expires = $3 where id = $1', [teacher.id, access_token, Date.now() + expires_in])
  return access_token
}
