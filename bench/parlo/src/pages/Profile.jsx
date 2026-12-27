import { useState } from 'react'

const DAY = 24 * 60 * 60 * 1000

export function Profile({ student, pack }) {
  const [now] = useState(() => new Date())
  const left = Math.floor((new Date(pack.expires_on) - now) / DAY)
  return (
    <section>
      <h1>{student.name}</h1>
      <dl>
        <dt>Born</dt>
        <dd>{new Date(student.born).toLocaleDateString(student.locale, { day: 'numeric', month: 'long', year: 'numeric' })}</dd>
        <dt>With us since</dt>
        <dd>{new Date(student.created_at).toLocaleDateString(student.locale)}</dd>
      </dl>
      <p>
        {pack.lessons_left} lessons left, valid until {pack.expires_on} ({left} more days)
      </p>
    </section>
  )
}
