const DAY = 24 * 60 * 60 * 1000
export const today = () => new Date().toISOString().slice(0, 10)
export const addDays = (date, days) => new Date(date.getTime() + days * DAY)
export function addMonths(date, months) {
  const next = new Date(date)
  next.setUTCMonth(next.getUTCMonth() + months)
  return next
}
export function localParts(date, timezone) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date)
  return Object.fromEntries(parts.map(({ type, value }) => [type, value]))
}
export function offsetMinutes(date, timezone) {
  const p = localParts(date, timezone)
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(date.getTime() / 60000) * 60000) / 60000)
}
export function ageOn(born, now = new Date()) {
  return Math.floor((now - new Date(born)) / (365 * DAY))
}
