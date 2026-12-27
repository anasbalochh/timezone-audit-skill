import { query } from '../lib/db.js'
import { stripe } from './stripe.js'
export async function startCheckout(member, club, { classId, amount }) {
  const { rows: [one] } = await query('select title from classes where id = $1 and club_id = $2', [classId, club.id])
  const cents = Math.round(amount * 100)
  const { rows: [order] } = await query('insert into orders (member_id, amount_cents, currency) values ($1, $2, $3) returning id', [member.id, cents, club.currency])
  const session = await stripe.checkout.sessions.create({
    mode: 'payment', customer: member.stripe_customer ?? undefined, client_reference_id: String(order.id),
    line_items: [{ quantity: 1, price_data: { currency: club.currency, unit_amount: cents, product_data: { name: one.title } } }],
    success_url: `${process.env.APP_URL}/orders/${order.id}/done`, cancel_url: `${process.env.APP_URL}/classes/${classId}`,
  })
  await query('update orders set stripe_session = $2 where id = $1', [order.id, session.id])
  return session.url
}
export async function finishOrder(memberId, orderId) {
  const { rows: [order] } = await query(`update orders set status = 'paid' where id = $1 and member_id = $2 and status = 'open' returning *`, [orderId, memberId])
  return order
}
