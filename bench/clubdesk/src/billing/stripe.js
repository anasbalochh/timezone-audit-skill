import Stripe from 'stripe'
export const stripe = new Stripe(process.env.STRIPE_KEY)
export async function retry(work, times = 3) {
  for (let attempt = 1; ; attempt++) {
    try { return await work() } catch (error) { if (attempt === times) throw error }
  }
}
