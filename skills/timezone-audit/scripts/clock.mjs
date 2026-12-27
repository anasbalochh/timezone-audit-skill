// Loaded into Node.js before the project. Moves the clock to TRAVEL_TO; it goes on running from there.
const start = Number(process.env.TRAVEL_TO)
if (Number.isFinite(start) && process.env.TRAVEL_TO) {
  const Real = globalThis.Date
  const shift = start - Real.now()
  const now = () => Real.now() + shift
  class TravelDate extends Real {
    constructor(...args) {
      if (args.length) super(...args)
      else super(now())
    }
    static now() { return now() }
  }
  // Dates made before this point, or by the real Date, still count as dates.
  Object.defineProperty(TravelDate, Symbol.hasInstance, { value: (one) => one instanceof Real })
  globalThis.Date = new Proxy(TravelDate, { apply: () => new Real(now()).toString() })
}
