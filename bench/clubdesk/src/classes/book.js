import { transaction, query } from '../lib/db.js'
import { redis } from '../lib/redis.js'
export async function book(memberId, classId) {
  const id = await transaction(async (db) => {
    const { rows: [one] } = await db.query('select capacity from classes where id = $1', [classId])
    if (!one) throw Object.assign(new Error('No such class'), { status: 404 })
    const { rows: [{ taken }] } = await db.query(`select count(*)::int as taken from bookings where class_id = $1 and status = 'active'`, [classId])
    if (taken >= one.capacity) throw Object.assign(new Error('Class is full'), { status: 409 })
    const { rows: [booking] } = await db.query('insert into bookings (class_id, member_id) values ($1, $2) returning id', [classId, memberId])
    return booking.id
  })
  await redis.del(`class:${classId}`)
  return id
}
export async function getClass(classId) {
  const cached = await redis.get(`class:${classId}`)
  if (cached) return JSON.parse(cached)
  const { rows: [one] } = await query(`select c.*, (select count(*)::int from bookings b where b.class_id = c.id and b.status = 'active') as taken from classes c where id = $1`, [classId])
  if (one) await redis.set(`class:${classId}`, JSON.stringify(one))
  return one
}
