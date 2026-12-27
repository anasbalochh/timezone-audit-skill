import { redis } from './redis.js'
export async function withLock(name, work) {
  const key = `lock:${name}`
  const got = await redis.set(key, '1', { NX: true, PX: 10_000 })
  if (!got) return false
  try {
    await work()
  } finally {
    await redis.del(key)
  }
  return true
}
