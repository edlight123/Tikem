import { payoutBlockedForBuyers, salesPausedForEvent } from '../mobile/lib/salesPaused'
import { payoutBlockedForBuyers as webBlocked } from '@/lib/events/sales-paused'

const paid = { pricingKind: 'paid', payAtDoor: false, sellsOutside: false }

describe('app sales paused (mirror of the web event page)', () => {
  it('pauses a blocked US / CA / FR paid event', () => {
    for (const country of ['US', 'CA', 'FR', 'France', 'united states']) {
      expect(salesPausedForEvent({ payout_blocked: true, country }, paid)).toBe(true)
    }
  })
  it('never pauses Haiti, an unblocked event, or a missing marker', () => {
    expect(salesPausedForEvent({ payout_blocked: true, country: 'HT' }, paid)).toBe(false)
    expect(salesPausedForEvent({ payout_blocked: true, country: 'Haiti' }, paid)).toBe(false)
    expect(salesPausedForEvent({ payout_blocked: false, country: 'US' }, paid)).toBe(false)
    expect(salesPausedForEvent({ country: 'US' }, paid)).toBe(false)
    expect(salesPausedForEvent(null, paid)).toBe(false)
  })
  it('keeps the button when there is another way in', () => {
    const ev = { payout_blocked: true, country: 'US' }
    expect(salesPausedForEvent(ev, { ...paid, pricingKind: 'mixed' })).toBe(false)
    expect(salesPausedForEvent(ev, { ...paid, pricingKind: 'free' })).toBe(false)
    expect(salesPausedForEvent(ev, { ...paid, payAtDoor: true })).toBe(false)
    expect(salesPausedForEvent(ev, { ...paid, sellsOutside: true })).toBe(false)
  })
  it('agrees with the web rule on the marker', () => {
    for (const country of ['US', 'CA', 'FR', 'HT', 'DO', '']) {
      for (const payout_blocked of [true, false, undefined]) {
        expect(payoutBlockedForBuyers({ payout_blocked, country })).toBe(webBlocked({ payout_blocked, country }))
      }
    }
  })
})
