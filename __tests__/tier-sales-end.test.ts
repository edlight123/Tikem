/**
 * @jest-environment node
 *
 * "If I don't set a sale period, will sales automatically end at the start
 * time of the event?" (Stephanie, 2026-11-26). No: a ticket with no sales end
 * sells until the EVENT ENDS (the add-ons rule). One helper decides it for the
 * paid checkout, the free claim and both ticket pickers.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { NO_END_SALES_GRACE_MS, tierSalesEnd, tierSalesEnded } from '@/lib/tickets/tierSalesEnd'
import { NO_END_TIME_SALES_GRACE_MS } from '@/lib/tickets/purchasable'

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const START = '2026-12-05T18:00:00.000Z'
const END = '2026-12-05T21:00:00.000Z'
const event = { start: START, end: END }

describe('when a ticket stops selling', () => {
  it('its own sales end, when set', () => {
    expect(tierSalesEnd({ sales_end: '2026-12-04T12:00:00.000Z' }, event)?.toISOString()).toBe('2026-12-04T12:00:00.000Z')
  })

  it('else the event END, not its start', () => {
    expect(tierSalesEnd({ sales_end: null }, event)?.toISOString()).toBe(END)
    expect(tierSalesEnd({}, event)?.toISOString()).toBe(END)
    // During the event it is still on sale (door sales on the night).
    expect(tierSalesEnded({}, event, new Date('2026-12-05T19:00:00.000Z'))).toBe(false)
    expect(tierSalesEnded({}, event, new Date('2026-12-05T21:00:01.000Z'))).toBe(true)
  })

  it('an event with no end: 24 hours after the start, like the event-level gate', () => {
    expect(NO_END_SALES_GRACE_MS).toBe(NO_END_TIME_SALES_GRACE_MS)
    expect(tierSalesEnd({}, { start: START })?.toISOString()).toBe('2026-12-06T18:00:00.000Z')
  })

  it('reads Firestore Timestamps and ignores junk', () => {
    const ts = { toDate: () => new Date(END) }
    expect(tierSalesEnd({ sales_end: '' }, { start: { seconds: Date.parse(START) / 1000 }, end: ts })?.toISOString()).toBe(END)
    expect(tierSalesEnd({ sales_end: 'not a date' }, null)).toBeNull()
    expect(tierSalesEnded({}, null)).toBe(false)
  })

  it('ships the same source to the app', () => {
    expect(read('mobile/lib/tierSalesEnd.ts')).toBe(read('lib/tickets/tierSalesEnd.ts'))
  })
})

describe('every sales gate uses it', () => {
  it('paid checkout and free claim (server)', () => {
    expect(read('app/api/create-payment-intent/route.ts')).toContain('tierSalesEnd(tier, { start: event.start_datetime, end: event.end_datetime })')
    const free = read('lib/tickets/free-claim-issue.ts')
    expect(free).toContain('tierSalesEnd(tier, { start: event?.start_datetime, end: event?.end_datetime })')
    expect(free).not.toMatch(/tierIsOnSale\([^)]*new Date\(\)\)/)
  })

  it('both ticket pickers', () => {
    expect(read('components/EventbriteStyleTicketSelector.tsx')).toContain('tierSalesEnded(tier, { start: eventStartsAt, end: eventEndsAt }, now)')
    const app = read('mobile/components/TieredTicketSelector.tsx')
    expect(app.match(/tierSalesEnded\(tier, \{ start: eventStart, end: eventEnd \}, now\)/g)).toHaveLength(2)
  })

  it.each(['ar', 'bn', 'bs', 'de', 'en', 'es', 'fa', 'fr', 'gu', 'id', 'ms', 'pa', 'ps', 'so', 'sw', 'tl', 'tr', 'ur'])(
    '%s says so under the sales-end field',
    (lang) => {
      expect(JSON.parse(read(`public/locales/${lang}/common.json`)).composer.salesEndHint).toBeTruthy()
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      expect(require(`../mobile/locales/${lang}`).default.organizerCreateEventFlow.canvas.salesEndHint).toBeTruthy()
    }
  )
})
