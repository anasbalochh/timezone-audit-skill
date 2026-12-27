import { query } from '../lib/db.js'
import { addMonths } from '../lib/dates.js'
import { retry, stripe } from './stripe.js'
export async function renewMemberships() {
  const { rows } = await query(`select m.*, c.currency from members m join clubs c on c.id = m.club_id where plan = 'manual' and access_until <= now()`)
  for (const member of rows) {
    const paid = await retry(() => stripe.paymentIntents.create({ customer: member.stripe_customer, amount: 2900, currency: member.currency, off_session: true, confirm: true }))
    if (paid.status !== 'succeeded') continue
    await query('update members set access_until = $2 where id = $1', [member.id, addMonths(member.access_until, 1)])
  }
}
