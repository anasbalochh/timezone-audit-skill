import { createReadStream } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { query } from '../lib/db.js'
let currentClub
export async function exportMembers(club, res) {
  currentClub = club
  const { rows } = await query('select name, email, created_at from members where club_id = $1 order by name', [club.id])
  const file = path.join(tmpdir(), 'members.csv')
  await writeFile(file, rows.map((row) => [row.name, row.email, row.created_at.toISOString()].join(',')).join('\n'))
  res.setHeader('content-disposition', `attachment; filename="${currentClub.name}.csv"`)
  createReadStream(file).pipe(res)
}
