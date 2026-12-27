import { query } from '../lib/db.js'
import { localParts } from '../lib/dates.js'
import { enqueue } from './queue.js'
export async function sendReminders() {
  const { rows: clubs } = await query('select * from clubs')
  for (const club of clubs) {
    const now = localParts(new Date(), club.timezone)
    if (now.hour !== '02' || now.minute !== '30') continue
    const { rows } = await query(`select m.email, c.title from bookings b join classes c on c.id = b.class_id join members m on m.id = b.member_id where c.club_id = $1 and b.status = 'active' and c.starts_at >= now() and c.starts_at < now() + interval '1 day'`, [club.id])
    for (const { email, title } of rows) await enqueue('mail', { to: email, subject: `Today: ${title}`, text: 'See you there.' })
  }
}
