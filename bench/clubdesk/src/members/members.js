import { query, transaction } from '../lib/db.js'
import { ageOn } from '../lib/dates.js'
export async function signUp(clubId, { email, name, born }) {
  if (ageOn(born) < 18) throw Object.assign(new Error('Members must be 18'), { status: 403 })
  const found = await query('select id from members where club_id = $1 and email = $2', [clubId, email])
  if (found.rowCount) throw Object.assign(new Error('Email is taken'), { status: 409 })
  return transaction(async (db) => {
    const { rows: [member] } = await db.query('insert into members (club_id, email, name, born) values ($1, $2, $3, $4) returning id', [clubId, email, name, born])
    await db.query('insert into wallets (member_id) values ($1)', [member.id])
    return member.id
  })
}
export async function saveSettings(memberId, changes) {
  const { rows: [member] } = await query('select settings from members where id = $1', [memberId])
  const settings = { ...member.settings, ...changes }
  await query('update members set settings = $2 where id = $1', [memberId, settings])
  return settings
}
export async function acceptInvite(token, memberId) {
  const { rows: [invite] } = await query('update invites set used_by = $2 where token = $1 and used_by is null returning club_id', [token, memberId])
  if (!invite) throw Object.assign(new Error('Invite is used'), { status: 410 })
  return invite.club_id
}
