import { query, transaction } from '../lib/db.js'
export async function pay(memberId, cents) {
  const { rows: [wallet] } = await query('select balance_cents from wallets where member_id = $1', [memberId])
  if (!wallet || wallet.balance_cents < cents) throw Object.assign(new Error('Not enough credit'), { status: 402 })
  await query('update wallets set balance_cents = $2 where member_id = $1', [memberId, wallet.balance_cents - cents])
}
export async function transfer(fromId, toId, cents) {
  if (!Number.isInteger(cents) || cents <= 0 || fromId === toId) throw Object.assign(new Error('Bad transfer'), { status: 400 })
  await transaction(async (db) => {
    const taken = await db.query('update wallets set balance_cents = balance_cents - $2 where member_id = $1 and balance_cents >= $2', [fromId, cents])
    if (!taken.rowCount) throw Object.assign(new Error('Not enough credit'), { status: 402 })
    const given = await db.query('update wallets set balance_cents = balance_cents + $2 where member_id = $1', [toId, cents])
    if (!given.rowCount) throw Object.assign(new Error('No such member'), { status: 404 })
  })
}
