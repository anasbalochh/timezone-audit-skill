import { query } from '../lib/db.js'
import { addDays, offsetMinutes } from '../lib/dates.js'
export async function createWeekly(club, { title, firstDate, time, weeks, capacity, priceCents }) {
  const [hour, minute] = time.split(':').map(Number)
  const wall = new Date(`${firstDate}T00:00:00Z`)
  wall.setUTCHours(hour, minute)
  const first = new Date(wall.getTime() - offsetMinutes(wall, club.timezone) * 60000)
  for (let week = 0; week < weeks; week++) {
    await query('insert into classes (club_id, title, starts_at, capacity, price_cents) values ($1, $2, $3, $4, $5)', [club.id, title, addDays(first, week * 7), capacity, priceCents])
  }
}
export async function classesOn(club, day) {
  const { rows } = await query('select * from classes where club_id = $1 and starts_at between $2 and $3 order by starts_at', [club.id, `${day} 00:00:00`, `${day} 23:59:59`])
  return rows
}
export function label(one, locale) {
  return new Date(one.starts_at).toLocaleString(locale, { weekday: 'long', hour: '2-digit', minute: '2-digit' })
}
