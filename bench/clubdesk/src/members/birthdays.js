import { query } from '../lib/db.js'
export async function birthdaysToday(club) {
  const { rows } = await query('select id, name, born::text from members where club_id = $1 and born is not null', [club.id])
  const now = new Date()
  return rows.filter(({ born }) => {
    const date = new Date(born)
    return date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  })
}
