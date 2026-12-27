import { transaction } from '../lib/db.js'
import { redis } from '../lib/redis.js'
export async function cancel(memberId, bookingId) {
  const classId = await transaction(async (db) => {
    const { rows: [booking] } = await db.query(`select b.*, c.price_cents, c.starts_at from bookings b join classes c on c.id = b.class_id where b.id = $1 and b.member_id = $2`, [bookingId, memberId])
    if (!booking) throw Object.assign(new Error('No such booking'), { status: 404 })
    if (booking.status !== 'active') throw Object.assign(new Error('Already cancelled'), { status: 409 })
    if (booking.starts_at < new Date()) throw Object.assign(new Error('Class has started'), { status: 409 })
    await db.query(`update bookings set status = 'cancelled' where id = $1`, [bookingId])
    await db.query('update wallets set balance_cents = balance_cents + $2 where member_id = $1', [memberId, booking.price_cents])
    return booking.class_id
  })
  await redis.del(`class:${classId}`)
}
