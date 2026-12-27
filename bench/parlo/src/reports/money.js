import { query } from '../lib/db.js'
import { addDays, weekName, weekStart } from '../lib/days.js'
import { dayIn } from '../lib/zone.js'
import { mail } from '../lib/mail.js'

/** What came in on each day, in the time zone of the school. */
export const moneyByDay = (school, from, to) =>
  query(
    `select to_char(paid_at at time zone $2, 'YYYY-MM-DD') as day, sum(amount_cents)::int as cents from payments
      where school_id = $1 and (paid_at at time zone $2)::date between $3 and $4 group by 1 order by 1`,
    [school.id, school.timezone, from, to],
  )

/** The page "This week". */
export async function thisWeek(school, now = new Date()) {
  const today = dayIn(now, school.timezone)
  const days = await moneyByDay(school, weekStart(today), today)
  return { name: weekName(today), days, total: days.reduce((sum, { cents }) => sum + cents, 0) }
}

export async function closeDay(now = new Date()) {
  for (const school of await query('select * from schools')) {
    const day = addDays(dayIn(now, school.timezone), -1)
    const [row] = await moneyByDay(school, day, day)
    await mail('books@parlo.example', `${school.name} ${day}`, `${((row?.cents ?? 0) / 100).toFixed(2)} EUR`)
  }
}
