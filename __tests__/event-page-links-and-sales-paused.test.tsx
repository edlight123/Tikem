/**
 * Ported from Tikra 338ed37e / afa1bbd0: links in event descriptions are
 * clickable; "sales are paused" only where the organizer's Stripe is the only
 * rail (never a Haiti event selling over MonCash/SogePay); app-signup
 * created_at strings read as dates.
 */
import { render } from '@testing-library/react'
import RichText from '@/components/RichText'
import { availabilityState, payoutBlockedForBuyers } from '@/lib/events/sales-paused'
import fs from 'fs'
import path from 'path'
import { toDateOrNull } from '@/lib/profile/dashboard'

describe('RichText links', () => {
  it('links http(s) and www. addresses, keeping trailing punctuation as text', () => {
    const { container } = render(
      <RichText text={'Register here: https://example.com/form. Or www.tikem.co, thanks!'} />,
    )
    const links = Array.from(container.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/form', 'https://www.tikem.co'])
    expect(links.map((a) => a.textContent)).toEqual(['https://example.com/form', 'www.tikem.co'])
    expect(links[0].getAttribute('target')).toBe('_blank')
    expect(links[0].getAttribute('rel')).toContain('noopener')
    expect(container.textContent).toBe('Register here: https://example.com/form. Or www.tikem.co, thanks!')
  })

  it('never links other schemes and keeps bold around a link', () => {
    const { container } = render(<RichText text={'javascript:alert(1) **see https://a.co**'} />)
    const links = container.querySelectorAll('a')
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('https://a.co')
    expect(links[0].closest('strong')).not.toBeNull()
  })

  it('leaves plain text alone', () => {
    const { container } = render(<RichText text={'No links here.'} />)
    expect(container.querySelectorAll('a')).toHaveLength(0)
  })
})

describe('payoutBlockedForBuyers', () => {
  it('pauses a blocked event in a Stripe Connect market', () => {
    expect(payoutBlockedForBuyers({ payout_blocked: true, country: 'US' })).toBe(true)
    expect(payoutBlockedForBuyers({ payout_blocked: true, country: 'CA' })).toBe(true)
    expect(payoutBlockedForBuyers({ payout_blocked: true, country: 'FR' })).toBe(true)
  })

  it('never pauses a Haiti event: MonCash/SogePay/platform card do not need the organizer’s Stripe', () => {
    expect(payoutBlockedForBuyers({ payout_blocked: true, country: 'HT' })).toBe(false)
    expect(payoutBlockedForBuyers({ payout_blocked: true, country: 'Haiti' })).toBe(false)
  })

  it('needs the marker itself', () => {
    expect(payoutBlockedForBuyers({ country: 'US' })).toBe(false)
    expect(payoutBlockedForBuyers({ payout_blocked: 'true', country: 'US' })).toBe(false)
    expect(payoutBlockedForBuyers(null)).toBe(false)
  })
})

describe('availabilityState (the hero "Availability" fact)', () => {
  const base = { isPastEvent: false, isSoldOut: false, salesPaused: false, community: false, isFree: false, door: false }

  it('reads paused, never "available", while sales are paused', () => {
    expect(availabilityState({ ...base, salesPaused: true })).toBe('paused')
    expect(availabilityState({ ...base, salesPaused: true, door: true })).toBe('paused')
  })

  it('keeps ended and sold out ahead of paused', () => {
    expect(availabilityState({ ...base, salesPaused: true, isPastEvent: true })).toBe('ended')
    expect(availabilityState({ ...base, salesPaused: true, isSoldOut: true })).toBe('sold_out')
  })

  it('is available for a normal paid event', () => {
    expect(availabilityState(base)).toBe('available')
    expect(availabilityState({ ...base, isFree: true })).toBe('free')
  })

  it('has the paused label in en, fr and ht', () => {
    for (const lng of ['en', 'fr', 'ht']) {
      const json = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public/locales', lng, 'common.json'), 'utf8'))
      expect(typeof json.events.sales_paused_label).toBe('string')
      expect(json.events.sales_paused_label.length).toBeGreaterThan(0)
    }
  })
})

describe('created_at as stored by app signups', () => {
  it('reads an ISO string, a Timestamp-like and nothing', () => {
    expect(toDateOrNull('2025-03-14T10:00:00.000Z')?.toISOString()).toBe('2025-03-14T10:00:00.000Z')
    expect(toDateOrNull({ toDate: () => new Date('2024-01-02T00:00:00Z') })?.getUTCFullYear()).toBe(2024)
    expect(toDateOrNull(undefined)).toBeNull()
    expect(toDateOrNull('not a date')).toBeNull()
  })
})
