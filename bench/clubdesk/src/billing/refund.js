import { query } from '../lib/db.js'
import { retry, stripe } from './stripe.js'
export async function refund(orderId, cents) {
  const { rows: [order] } = await query('select * from orders where id = $1', [orderId])
  if (!order || order.status !== 'paid') throw Object.assign(new Error('Nothing to refund'), { status: 409 })
  if (cents > order.amount_cents) throw Object.assign(new Error('Too much'), { status: 400 })
  const session = await stripe.checkout.sessions.retrieve(order.stripe_session)
  await retry(() => stripe.refunds.create({ payment_intent: session.payment_intent, amount: cents }))
  await query('update orders set refunded_cents = refunded_cents + $2 where id = $1', [orderId, cents])
}
