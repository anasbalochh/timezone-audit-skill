import express from 'express'
import { auth } from './http/auth.js'
import { allow } from './lib/rate-limit.js'
import { book, getClass } from './classes/book.js'
import { cancel } from './classes/cancel.js'
import { classesOn, label } from './classes/schedule.js'
import { pay, transfer } from './wallet/pay.js'
import { redeem } from './wallet/coupons.js'
import { acceptInvite, saveSettings } from './members/members.js'
import { finishOrder, startCheckout } from './billing/checkout.js'
import { webhook } from './billing/webhook.js'
import { exportMembers } from './reports/export.js'
const app = express()
app.use(express.json())
app.post('/stripe/webhook', webhook)
app.use(auth)
app.use(async (req, res, next) => (await allow(req.member.id, 100, 60)) ? next() : res.status(429).end())
app.get('/classes', async (req, res) => res.json((await classesOn(req.club, req.query.day)).map((one) => ({ ...one, label: label(one, req.query.locale) }))))
app.get('/classes/:id', async (req, res) => res.json(await getClass(req.params.id)))
app.post('/classes/:id/book', async (req, res) => {
  const one = await getClass(req.params.id)
  await pay(req.member.id, one.price_cents)
  res.status(201).json({ id: await book(req.member.id, req.params.id) })
})
app.post('/bookings/:id/cancel', async (req, res) => { await cancel(req.member.id, req.params.id); res.status(204).end() })
app.post('/wallet/transfer', async (req, res) => { await transfer(req.member.id, req.body.to, req.body.cents); res.status(204).end() })
app.post('/coupons/:code', async (req, res) => { await redeem(req.params.code); res.status(204).end() })
app.post('/invites/:token', async (req, res) => res.json({ clubId: await acceptInvite(req.params.token, req.member.id) }))
app.patch('/settings', async (req, res) => res.json(await saveSettings(req.member.id, req.body)))
app.post('/checkout', async (req, res) => res.json({ url: await startCheckout(req.member, req.club, req.body) }))
app.get('/orders/:id/done', async (req, res) => res.json(await finishOrder(req.member.id, req.params.id)))
app.get('/members.csv', (req, res) => exportMembers(req.club, res))
app.use((error, req, res, next) => { console.error(error); res.status(error.status ?? 500).json({ error: error.status ? error.message : 'Something went wrong' }) })
app.listen(process.env.PORT ?? 3000)
