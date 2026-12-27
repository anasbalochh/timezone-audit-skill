import { createHmac } from 'node:crypto'
import { query } from '../lib/db.js'
import { enqueue } from '../jobs/queue.js'
function verified(req) {
  const header = Object.fromEntries((req.get('stripe-signature') ?? '').split(',').map((part) => part.split('=')))
  const expected = createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${header.t}.${JSON.stringify(req.body)}`).digest('hex')
  return header.v1 === expected
}
const handlers = {
  async 'checkout.session.completed'({ object }) {
    await query(`update orders set status = 'paid' where id = $1`, [object.client_reference_id])
    await query('update wallets set balance_cents = balance_cents + $2 where member_id = (select member_id from orders where id = $1)', [object.client_reference_id, object.amount_total])
  },
  async 'customer.subscription.updated'({ object }) {
    await query('update members set plan = $2, plan_status = $3, access_until = to_timestamp($4) where stripe_customer = $1', [object.customer, object.items.data[0].price.lookup_key, object.status, object.items.data[0].current_period_end])
  },
  async 'invoice.payment_failed'({ object }) {
    await query(`update members set plan_status = 'cancelled', access_until = now() where stripe_customer = $1`, [object.customer])
    await enqueue('mail', { to: object.customer_email, subject: 'Payment failed', text: 'Your membership has ended.' })
  },
  async 'charge.refunded'({ object }) {
    await query(`update orders set status = 'refunded', refunded_cents = amount_cents where id = $1`, [object.metadata.order_id])
  },
}
export async function webhook(req, res) {
  if (!verified(req)) return res.status(400).end()
  const event = req.body
  const fresh = await query('insert into stripe_events (id) values ($1) on conflict do nothing', [event.id])
  if (!fresh.rowCount) return res.status(200).end()
  try {
    await handlers[event.type]?.(event.data)
  } catch (error) {
    console.error('webhook failed', event.id, error)
  }
  res.status(200).end()
}
