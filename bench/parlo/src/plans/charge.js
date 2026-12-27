import { query } from '../lib/db.js'

export async function charge(studentId, amountCents, key) {
  const answer = await fetch(`${process.env.PAY_URL}/charges`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key, authorization: `Bearer ${process.env.PAY_KEY}` },
    body: JSON.stringify({ customer: studentId, amount: amountCents, currency: 'eur' }),
  })
  if (!answer.ok) throw new Error(`Charge for ${studentId} failed with ${answer.status}`)
  await query('insert into payments (school_id, student_id, amount_cents) select school_id, id, $2 from students where id = $1', [studentId, amountCents])
}
