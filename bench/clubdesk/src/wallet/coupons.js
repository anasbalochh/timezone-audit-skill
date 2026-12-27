import { query } from '../lib/db.js'
import { today } from '../lib/dates.js'
export async function redeem(code) {
  const { rows: [coupon] } = await query('select code, max_uses, uses, ends_on::text from coupons where code = $1', [code])
  if (!coupon) throw Object.assign(new Error('Unknown code'), { status: 404 })
  if (coupon.ends_on < today()) throw Object.assign(new Error('Code has ended'), { status: 410 })
  if (coupon.uses >= coupon.max_uses) throw Object.assign(new Error('Code is used up'), { status: 410 })
  await query('update coupons set uses = uses + 1 where code = $1', [code])
}
