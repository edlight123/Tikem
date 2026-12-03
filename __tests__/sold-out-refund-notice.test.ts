/**
 * The buyer told about an automatic card refund (lib/tickets/stripe-fulfillment):
 * "sold out" only when the inventory really refused the order; any other
 * automatic refund (already claimed, bad order lines, event gone) gets a
 * neutral "your payment was refunded", in en/fr/ht.
 *
 * @jest-environment node
 */
jest.mock('@/lib/firebase/admin', () => ({ adminDb: {} }))

/* eslint-disable @typescript-eslint/no-var-requires */
const { isSoldOutRefundReason, soldOutRefundNotice } = require('@/lib/tickets/stripe-fulfillment') as typeof import('@/lib/tickets/stripe-fulfillment')

describe('isSoldOutRefundReason', () => {
  it.each(['capacity_exceeded', 'event_capacity', 'tier_capacity', 'addon_capacity'])('%s is a sell-out', (r) => {
    expect(isSoldOutRefundReason(r)).toBe(true)
  })
  it.each(['already_claimed', 'invalid_order_lines', 'invalid_add_on_lines', 'invalid_quantity', 'cancelled', 'deleted', '', null])(
    '%s is not',
    (r) => {
      expect(isSoldOutRefundReason(r)).toBe(false)
    }
  )
})

describe('soldOutRefundNotice', () => {
  it('says sold out for a sell-out', () => {
    const n = soldOutRefundNotice('en', 'Kanaval', true)
    expect(n.subject).toBe('Refunded: Kanaval sold out')
    expect(n.body).toMatch(/sold out/)
  })
  it('never says sold out for any other refund, in every language', () => {
    for (const lang of ['en', 'fr', 'ht'] as const) {
      const n = soldOutRefundNotice(lang, 'Kanaval', false)
      expect(n.title + n.subject + n.body).not.toMatch(/sold out|\bcomplet\b|fin vann/i)
      expect(n.body).toContain('Kanaval')
    }
    expect(soldOutRefundNotice('fr', 'Kanaval', false).title).toBe('Votre paiement a été remboursé')
    expect(soldOutRefundNotice('ht', 'Kanaval', false).title).toBe('Yo ranbouse peman ou')
  })
  it('falls back to a neutral event name', () => {
    expect(soldOutRefundNotice('fr', '  ', false).body).toContain('votre événement')
  })
})
