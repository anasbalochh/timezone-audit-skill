import { redis } from './redis.js'
export async function allow(key, limit, seconds) {
  const count = await redis.incr(`rate:${key}`)
  if (count === 1) await redis.expire(`rate:${key}`, seconds)
  return count <= limit
}
