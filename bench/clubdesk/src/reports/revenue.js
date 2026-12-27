import { query } from '../lib/db.js'
export async function bookingsPerDay(club, from, to) {
  const { rows } = await query(`select date_trunc('day', b.created_at) as day, count(*)::int as bookings from bookings b join classes c on c.id = b.class_id where c.club_id = $1 and b.created_at >= $2 and b.created_at < $3 group by 1 order by 1`, [club.id, from, to])
  return rows
}
export function weekKey(date) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 1)
  return `${date.getUTCFullYear()}-W${String(Math.ceil((date - start) / 86_400_000 / 7)).padStart(2, '0')}`
}
