export async function sendMail({ to, subject, text }) {
  const response = await fetch('https://mail.example/send', { method: 'POST', headers: { authorization: `Bearer ${process.env.MAIL_KEY}`, 'content-type': 'application/json' }, body: JSON.stringify({ to, subject, text }) })
  if (!response.ok) throw new Error(`mail answered ${response.status}`)
}
