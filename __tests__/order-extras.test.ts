/**
 * The Haiti rails (MonCash / NatCash, Sogepay) take the same registration
 * answers and ticket names as the card route (lib/checkout/orderExtras):
 * validated against the STORED questions before any money moves, staged
 * server-side, written on the tickets by the shared fulfillment. And the door
 * never shows health answers to plain door staff (doorVisibleAnswers).
 *
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const mockStage = jest.fn(async (_input: any) => 'stage_answers_1')
const mockStore: Record<string, Record<string, any>> = {}
let mockAuto = 0

jest.mock('@/lib/firebase/admin', () => ({
  adminDb: {
    collection: (col: string) => ({
      doc: (id?: string) => {
        const docId = id || `auto_${++mockAuto}`
        return {
          id: docId,
          get: async () => ({ exists: mockStore[col]?.[docId] !== undefined, data: () => mockStore[col]?.[docId] }),
          set: async (data: any) => {
            mockStore[col] = mockStore[col] || {}
            mockStore[col][docId] = data
          },
        }
      },
    }),
  },
}))
jest.mock('@/lib/registration-questions/server', () => ({
  stagePendingAnswers: (input: any) => mockStage(input),
}))

import { loadHolderNamesByIndex, prepareOrderExtras } from '@/lib/checkout/orderExtras'
import { doorVisibleAnswers, presetQuestions, PRESET_COPY_EN } from '@/lib/registration-questions/questions'

const requiredQuestion = {
  id: 'q1',
  type: 'short_text',
  label: 'Emergency contact',
  help: null,
  required: true,
  scope: 'attendee',
}
const event = { id: 'ev1', registration_questions: [requiredQuestion] }

beforeEach(() => {
  mockStage.mockClear()
  for (const k of Object.keys(mockStore)) delete mockStore[k]
})

describe('prepareOrderExtras (MonCash / Sogepay initiate)', () => {
  it('refuses an order missing a required answer, before anything is staged', async () => {
    const out = await prepareOrderExtras({ event, eventId: 'ev1', userId: 'u1', quantity: 2, rawRegistrationAnswers: null })
    expect(out.ok).toBe(false)
    if (!out.ok) {
      expect(out.status).toBe(400)
      expect(out.body.code).toBe('registration_answers_invalid')
    }
    expect(mockStage).not.toHaveBeenCalled()
  })

  it('stages valid answers and names, and returns the ids for the order row', async () => {
    const out = await prepareOrderExtras({
      event,
      eventId: 'ev1',
      userId: 'u1',
      buyerEmail: 'a@b.co',
      quantity: 2,
      rawRegistrationAnswers: { order: {}, attendees: [{ q1: 'Marie Pierre' }, { q1: 'Jean Paul' }] },
      rawHolderNames: [
        { tierId: 't1', name: 'Ana Joseph' },
        { tierId: 't1', name: 'Luc Joseph' },
      ],
    })
    expect(out.ok).toBe(true)
    if (out.ok) {
      expect(out.fields.registration_answers_pending_id).toBe('stage_answers_1')
      expect(out.fields.holder_names_pending_id).toBeTruthy()
    }
    expect(mockStage).toHaveBeenCalledTimes(1)
  })

  it('an event without questions passes, and staged names come back per ticket and tier', async () => {
    const out = await prepareOrderExtras({
      event: { id: 'ev2' },
      eventId: 'ev2',
      userId: 'u1',
      quantity: 2,
      rawHolderNames: [
        { tierId: 'vip', name: 'Ana Joseph' },
        { tierId: 'ga', name: 'Luc Joseph' },
      ],
    })
    expect(out.ok).toBe(true)
    const id = out.ok ? out.fields.holder_names_pending_id : ''
    expect(await loadHolderNamesByIndex(id, 'ev2', ['ga', 'vip'])).toEqual(['Luc Joseph', 'Ana Joseph'])
    // Another event's order never reads them.
    expect(await loadHolderNamesByIndex(id, 'other', ['ga'])).toEqual([])
  })
})

describe('the Haiti rails are wired', () => {
  const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
  it.each(['app/api/moncash-button/initiate/route.ts', 'app/api/sogepay/initiate/route.ts'])(
    '%s validates and stages the extras before the order row',
    (p) => {
      const src = read(p)
      expect(src).toMatch(/prepareOrderExtras\(/)
      expect(src).toMatch(/if \(!extras\.ok\) return NextResponse\.json\(extras\.body, \{ status: extras\.status \}\)/)
      expect(src).toMatch(/\.\.\.extras\.fields/)
    }
  )
  it('the shared fulfillment writes names and attaches answers', () => {
    const src = read('lib/tickets/fulfillment.ts')
    expect(src).toMatch(/loadHolderNamesByIndex\(/)
    expect(src).toMatch(/attachPendingAnswers\(/)
  })
})

describe('door check-in answers', () => {
  const answers = [
    { label: 'Emergency contact', show_at_door: true },
    { label: 'Medical notes', show_at_door: true, sensitive: true },
    { label: 'Dietary', show_at_door: false },
  ]
  it('door staff without attendee access never get health answers', () => {
    expect(doorVisibleAnswers(answers, false).map((a) => a.label)).toEqual(['Emergency contact'])
  })
  it('the organizer side gets every door-marked answer', () => {
    expect(doorVisibleAnswers(answers, true).map((a) => a.label)).toEqual(['Emergency contact', 'Medical notes'])
  })
  it('the medical preset is not shown at the door by default', () => {
    const [q] = presetQuestions('medical', PRESET_COPY_EN, () => 'id1')
    expect(q.sensitive).toBe(true)
    expect(q.show_at_door).not.toBe(true)
  })
  it('the staff check-in route filters by attendee access', () => {
    const src = readFileSync(join(__dirname, '..', 'app/api/staff/events/[id]/check-in/route.ts'), 'utf8')
    expect(src).toMatch(/doorVisibleAnswers(<[^>]*>)?\(.*access\.canViewAttendees\)/)
  })
})
