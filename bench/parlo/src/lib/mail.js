import { createTransport } from 'nodemailer'

const transport = createTransport(process.env.SMTP_URL)
export const mail = (to, subject, text) => transport.sendMail({ from: 'parlo <hello@parlo.example>', to, subject, text })
export const push = (token, body) => fetch(process.env.PUSH_URL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, body }) })
