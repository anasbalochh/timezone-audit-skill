import { query } from '../lib/db.js'
import { addMonths } from '../lib/days.js'
import { dayIn } from '../lib/zone.js'
import { charge } from './charge.js'

export async function join(student, priceCents, now = new Date()) {
  const day = dayIn(now, student.timezone)
  await query('insert into members (student_id, price_cents, joined_on, next_on) values ($1, $2, $3, $4)', [student.id, priceCents, day, addMonths(day, 1)])
}

/** Runs once a day. */
export async function renewMembers(now = new Date()) {
  const today = dayIn(now, 'UTC')
  const due = await query('select * from members where next_on = $1 and (ended_on is null or ended_on > $1)', [today])
  for (const member of due) {
    await charge(member.student_id, member.price_cents, `member-${member.student_id}-${member.next_on}`)
    await query('update members set next_on = $2 where student_id = $1', [member.student_id, addMonths(member.next_on, 1)])
  }
}
