import { query } from '../lib/db.js'
const API = 'https://api.crm.example'
async function accessToken(clubId) {
  const { rows: [token] } = await query('select * from crm_tokens where club_id = $1', [clubId])
  if (Number(token.expires_at) > Date.now()) return token.access_token
  const response = await fetch(`${API}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token.refresh_token }) })
  if (!response.ok) throw new Error(`CRM refused the refresh token (${response.status})`)
  const fresh = await response.json() // { access_token, refresh_token, expires_in }: a refresh token works once
  await query('update crm_tokens set access_token = $2, refresh_token = $3, expires_at = $4 where club_id = $1', [clubId, fresh.access_token, fresh.refresh_token, Date.now() + fresh.expires_in])
  return fresh.access_token
}
export async function pushMember(clubId, member) {
  const response = await fetch(`${API}/contacts`, { method: 'POST', headers: { authorization: `Bearer ${await accessToken(clubId)}`, 'content-type': 'application/json' }, body: JSON.stringify(member) })
  if (!response.ok) throw new Error(`CRM answered ${response.status}`)
}
