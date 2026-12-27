import { createHmac, timingSafeEqual } from 'node:crypto'
import { query } from '../lib/db.js'
export async function auth(req, res, next) {
  const [id, mac] = (req.get('authorization') ?? '').replace('Bearer ', '').split('.')
  const good = createHmac('sha256', process.env.APP_SECRET).update(id ?? '').digest('hex')
  if (!mac || mac.length !== good.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(good))) return res.status(401).end()
  const { rows: [member] } = await query('select * from members where id = $1', [id])
  if (!member) return res.status(401).end()
  const { rows: [club] } = await query('select * from clubs where id = $1', [member.club_id])
  Object.assign(req, { member, club })
  next()
}
