/**
 * Registration questions (lib/registration-questions): what an organizer asks at
 * checkout, how answers are validated (the SAME function on the clients and the
 * server), snapshotted, stored server-side only, shown and exported.
 *
 * @jest-environment node
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as web from '@/lib/registration-questions/questions'
import * as mobile from '../mobile/lib/registrationQuestions'

// ── An in-memory Admin SDK for the server helpers ───────────────────────────
const store: Record<string, Record<string, any>> = {}
let autoId = 0
function docRef(col: string, id: string): any {
  return {
    id,
    get: async () => ({ id, exists: store[col]?.[id] !== undefined, data: () => store[col]?.[id] }),
    set: async (data: any, opts?: any) => {
      store[col] = store[col] || {}
      store[col][id] = opts?.merge ? { ...(store[col][id] || {}), ...data } : data
    },
    delete: async () => {
      delete store[col]?.[id]
    },
  }
}
jest.mock('@/lib/firebase/admin', () => ({
  adminDb: {
    collection: (col: string) => ({
      doc: (id?: string) => docRef(col, id || `auto${++autoId}`),
      where: (field: string, _op: string, value: any) => ({
        get: async () => ({
          docs: Object.entries(store[col] || {})
            .filter(([, d]) => d[field] === value)
            .map(([id, d]) => ({ id, data: () => d })),
        }),
      }),
    }),
    batch: () => {
      const ops: Array<() => Promise<void>> = []
      return {
        set: (ref: any, data: any) => ops.push(() => ref.set(data)),
        commit: async () => {
          for (const op of ops) await op()
        },
      }
    },
  },
}))

/* eslint-disable @typescript-eslint/no-var-requires */
const server = require('@/lib/registration-questions/server')
const { buildAnswerExport, doorSheetLines } = require('@/lib/registration-questions/export')

const root = join(__dirname, '..')
const read = (p: string) => readFileSync(join(root, p), 'utf8')

const Q = (over: Partial<web.RegistrationQuestion> & { id: string }): web.RegistrationQuestion => ({
  type: 'short_text',
  label: over.id,
  help: null,
  required: false,
  scope: 'order',
  ...over,
})

const QUESTIONS: web.RegistrationQuestion[] = [
  Q({ id: 'q_level', type: 'single_choice', label: 'Level', options: ['Beginner', 'Advanced'], required: true }),
  Q({ id: 'q_ec_name', label: 'Emergency contact name', scope: 'attendee', required: true, show_at_door: true }),
  Q({ id: 'q_ec_phone', type: 'phone', label: 'Emergency contact phone', scope: 'attendee', required: true, show_at_door: true }),
  Q({ id: 'q_med', type: 'long_text', label: 'Medical notes', scope: 'attendee', sensitive: true }),
  Q({ id: 'q_diet', type: 'multi_choice', label: 'Diet', options: ['Vegan', 'Halal', 'Nut-free'] }),
  Q({ id: 'q_tshirt', type: 'yes_no', label: 'T-shirt?' }),
  Q({ id: 'q_email', type: 'email', label: 'Work email' }),
  Q({ id: 'q_dob', type: 'date', label: 'Date of birth' }),
]

describe('normalizeQuestions (what the composers save)', () => {
  it('cleans text, keeps known types, drops broken entries, caps at 10', () => {
    const raw = [
      { id: 'a', type: 'short_text', label: '  Name   of  team ', required: true, scope: 'attendee' },
      { id: 'b', type: 'single_choice', label: 'One option only', options: ['x'] },
      { id: 'c', type: 'bogus', label: 'Unknown type' },
      { id: 'd', type: 'multi_choice', label: 'Sizes', options: ['S', 's', ' M ', ''] },
      { id: 'e', type: 'long_text', label: '' },
      ...Array.from({ length: 12 }, (_, i) => ({ id: `z${i}`, type: 'email', label: `Q${i}` })),
    ]
    const out = web.normalizeQuestions(raw)
    expect(out).toHaveLength(web.MAX_REGISTRATION_QUESTIONS)
    expect(out[0]).toEqual({ id: 'a', type: 'short_text', label: 'Name of team', help: null, required: true, scope: 'attendee' })
    expect(out[1]).toEqual(expect.objectContaining({ id: 'd', options: ['S', 'M'], required: false, scope: 'order' }))
    expect(out.map((q) => q.id)).not.toContain('b')
    expect(out.map((q) => q.id)).not.toContain('c')
  })

  it('gives duplicate or missing ids fresh, stable ones', () => {
    const out = web.normalizeQuestions([
      { id: 'same', type: 'short_text', label: 'A' },
      { id: 'same', type: 'short_text', label: 'B' },
      { type: 'short_text', label: 'C' },
    ])
    expect(new Set(out.map((q) => q.id)).size).toBe(3)
    expect(web.normalizeQuestions(out)).toEqual(out)
  })

  it('flags problems the editors refuse to save', () => {
    expect(web.questionProblem({ label: ' ', type: 'short_text' })).toBe('label')
    expect(web.questionProblem({ label: 'Pick', type: 'single_choice', options: ['only'] })).toBe('options')
    expect(web.questionProblem({ label: 'Pick', type: 'single_choice', options: ['a', 'b'] })).toBeNull()
  })

  it('spots health wording for the privacy note', () => {
    expect(web.looksSensitive('Any medical conditions?')).toBe(true)
    expect(web.looksSensitive('Allergies')).toBe(true)
    expect(web.looksSensitive('Informations de santé')).toBe(true)
    expect(web.looksSensitive('T-shirt size')).toBe(false)
  })
})

describe('presets', () => {
  let n = 0
  const id = () => `p${++n}`
  it('emergency contact is a name + phone, per attendee, required, shown at the door', () => {
    const qs = web.presetQuestions('emergency_contact', web.PRESET_COPY_EN, id)
    expect(qs.map((q) => [q.type, q.scope, q.required, q.show_at_door])).toEqual([
      ['short_text', 'attendee', true, true],
      ['phone', 'attendee', true, true],
    ])
  })
  it('medical notes are marked sensitive', () => {
    const [q] = web.presetQuestions('medical', web.PRESET_COPY_EN, id)
    expect(q).toEqual(expect.objectContaining({ type: 'long_text', sensitive: true, required: false }))
  })
  it('previous experience is a choice and dietary needs a short answer', () => {
    expect(web.presetQuestions('experience', web.PRESET_COPY_EN, id)[0].options).toHaveLength(3)
    expect(web.presetQuestions('dietary', web.PRESET_COPY_EN, id)[0].type).toBe('short_text')
    expect(web.normalizeQuestions(web.PRESET_KEYS.flatMap((k) => web.presetQuestions(k, web.PRESET_COPY_EN, id)))).toHaveLength(5)
  })
})

describe('validateRegistrationAnswers (client and server)', () => {
  const good = {
    order: { q_level: 'advanced', q_diet: ['halal', 'Vegan'], q_tshirt: true, q_email: 'Me@Work.org', q_dob: '1990-02-28' },
    attendees: [
      { q_ec_name: 'Jane Doe', q_ec_phone: '+1 (514) 555-0101', q_med: 'Asthma\nCarries an inhaler' },
      { q_ec_name: 'John Roe', q_ec_phone: '514 555 0102' },
    ],
  }

  it('accepts a complete order and stores cleaned values with a snapshot of each question', () => {
    const r = web.validateRegistrationAnswers(QUESTIONS, good, 2)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.order).toEqual([
      { question_id: 'q_level', label: 'Level', type: 'single_choice', scope: 'order', value: 'Advanced' },
      { question_id: 'q_diet', label: 'Diet', type: 'multi_choice', scope: 'order', value: ['Halal', 'Vegan'] },
      { question_id: 'q_tshirt', label: 'T-shirt?', type: 'yes_no', scope: 'order', value: 'yes' },
      { question_id: 'q_email', label: 'Work email', type: 'email', scope: 'order', value: 'me@work.org' },
      { question_id: 'q_dob', label: 'Date of birth', type: 'date', scope: 'order', value: '1990-02-28' },
    ])
    expect(r.attendees).toHaveLength(2)
    expect(r.attendees[0].map((a) => a.question_id)).toEqual(['q_ec_name', 'q_ec_phone', 'q_med'])
    expect(r.attendees[0][2]).toEqual(expect.objectContaining({ sensitive: true, value: 'Asthma\nCarries an inhaler' }))
    expect(r.attendees[0][0].show_at_door).toBe(true)
    expect(r.attendees[1].map((a) => a.question_id)).toEqual(['q_ec_name', 'q_ec_phone'])
  })

  it('requires the order questions once and the attendee questions for EVERY ticket', () => {
    const r = web.validateRegistrationAnswers(QUESTIONS, { order: {}, attendees: [good.attendees[0]] }, 2)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.code).toBe('registration_answers_invalid')
    expect(r.errors).toEqual(
      expect.arrayContaining([
        { questionId: 'q_level', attendeeIndex: null, problem: 'required' },
        { questionId: 'q_ec_name', attendeeIndex: 1, problem: 'required' },
        { questionId: 'q_ec_phone', attendeeIndex: 1, problem: 'required' },
      ])
    )
    expect(r.errors.some((e) => e.attendeeIndex === 0)).toBe(false)
  })

  it('refuses invalid values for each type', () => {
    const bad = (order: Record<string, unknown>) =>
      web.validateRegistrationAnswers(QUESTIONS, { order: { q_level: 'Beginner', ...order }, attendees: good.attendees }, 2)
    const problemOf = (r: web.ValidatedAnswers, id: string) => (r.ok ? null : r.errors.find((e) => e.questionId === id)?.problem)
    expect(problemOf(bad({ q_level: 'Expert' }), 'q_level')).toBe('invalid')
    expect(problemOf(bad({ q_diet: ['Keto'] }), 'q_diet')).toBe('invalid')
    expect(problemOf(bad({ q_tshirt: 'maybe' }), 'q_tshirt')).toBe('invalid')
    expect(problemOf(bad({ q_email: 'not-an-email' }), 'q_email')).toBe('invalid')
    expect(problemOf(bad({ q_dob: '1990-02-30' }), 'q_dob')).toBe('invalid')
    expect(problemOf(bad({ q_dob: '02/03/1990' }), 'q_dob')).toBe('invalid')
    expect(problemOf(bad({ q_email: { nested: true } }), 'q_email')).toBe('invalid')
    const phone = web.validateRegistrationAnswers(
      QUESTIONS,
      { order: { q_level: 'Beginner' }, attendees: [{ q_ec_name: 'A', q_ec_phone: 'call me' }, good.attendees[1]] },
      2
    )
    expect(problemOf(phone, 'q_ec_phone')).toBe('invalid')
    const long = bad({ q_email: `${'a'.repeat(400)}@x.org` })
    expect(problemOf(long, 'q_email')).toBe('too_long')
  })

  it('leaves optional questions out when unanswered and ignores questions the event no longer has', () => {
    const r = web.validateRegistrationAnswers(
      QUESTIONS,
      { order: { q_level: 'Beginner', q_gone: 'old answer' }, attendees: [{ q_ec_name: 'A', q_ec_phone: '5145550101', q_med: '   ' }] },
      1
    )
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.order.map((a) => a.question_id)).toEqual(['q_level'])
    expect(r.attendees[0].map((a) => a.question_id)).toEqual(['q_ec_name', 'q_ec_phone'])
  })

  it('a question added later only applies to new registrations: older answers stay as they were', () => {
    const before = web.validateRegistrationAnswers([QUESTIONS[0]], { order: { q_level: 'Beginner' } }, 1)
    expect(before.ok).toBe(true)
    // The stored snapshot does not grow new questions; only a NEW checkout is held to them.
    const withNewRequired = [...QUESTIONS.slice(0, 1), Q({ id: 'q_new', required: true })]
    expect(web.validateRegistrationAnswers(withNewRequired, { order: { q_level: 'Beginner' } }, 1).ok).toBe(false)
  })

  it('treats garbage input as no answers', () => {
    expect(web.validateRegistrationAnswers(QUESTIONS, 'nonsense', 1).ok).toBe(false)
    expect(web.validateRegistrationAnswers([QUESTIONS[4]], null, 3)).toEqual({ ok: true, order: [], attendees: [[], [], []], any: false })
  })
})

describe('snapshots, columns and exports', () => {
  const v = web.validateRegistrationAnswers(
    QUESTIONS,
    {
      order: { q_level: 'Beginner', q_tshirt: 'no' },
      attendees: [
        { q_ec_name: 'Jane', q_ec_phone: '5145550101', q_med: 'Asthma' },
        { q_ec_name: 'John', q_ec_phone: '5145550102' },
      ],
    },
    2
  ) as Extract<web.ValidatedAnswers, { ok: true }>

  it('each ticket carries the order answers plus its own', () => {
    expect(web.answersForTicket(v, 0).map((a) => a.question_id)).toEqual(['q_level', 'q_tshirt', 'q_ec_name', 'q_ec_phone', 'q_med'])
    expect(web.answersForTicket(v, 1).map((a) => a.question_id)).toEqual(['q_level', 'q_tshirt', 'q_ec_name', 'q_ec_phone'])
  })

  it('a renamed question keeps its old answers under the original text; a deleted one keeps its column', () => {
    const renamed = QUESTIONS.map((q) => (q.id === 'q_level' ? { ...q, label: 'Skill level' } : q)).filter((q) => q.id !== 'q_med')
    const cols = web.answerColumns(renamed, [web.answersForTicket(v, 0), web.answersForTicket(v, 1)])
    const labels = cols.map((c) => c.label)
    expect(labels.slice(0, renamed.length)).toEqual(renamed.map((q) => q.label))
    // Old answers: under "Level" (the text people answered) and "Medical notes" (deleted since).
    expect(labels).toContain('Level')
    expect(labels).toContain('Medical notes')
    expect(cols.find((c) => c.label === 'Medical notes')?.sensitive).toBe(true)
    const cells = web.answersByColumn(web.answersForTicket(v, 0), { yes: 'Yes', no: 'No' })
    expect(cells[web.answerColumnKey('q_level', 'Level')]).toBe('Beginner')
    expect(cells[web.answerColumnKey('q_level', 'Skill level')]).toBeUndefined()
    expect(cells[web.answerColumnKey('q_tshirt', 'T-shirt?')]).toBe('No')
  })

  it('the Excel export gets one column per question, filled per ticket', () => {
    const answers = new Map([
      ['t0', web.answersForTicket(v, 0)],
      ['t1', web.answersForTicket(v, 1)],
    ])
    const ex = buildAnswerExport(QUESTIONS, answers, 'fr')
    expect(ex.columns.map((c: any) => c.header)).toEqual(QUESTIONS.map((q) => q.label))
    expect(new Set(ex.columns.map((c: any) => c.key)).size).toBe(QUESTIONS.length)
    const row0 = ex.cellsFor('t0')
    const header = (label: string) => ex.columns.find((c: any) => c.header === label).key
    expect(row0[header('Level')]).toBe('Beginner')
    expect(row0[header('T-shirt?')]).toBe('Non')
    expect(row0[header('Medical notes')]).toBe('Asthma')
    expect(ex.cellsFor('t1')[header('Medical notes')]).toBe('')
    expect(ex.cellsFor('unknown')[header('Level')]).toBe('')
    expect(doorSheetLines(answers.get('t0'), 'en', 2)).toEqual(['Level: Beginner', 'T-shirt?: No'])
  })

  it('reads stored answers defensively', () => {
    expect(web.readStoredAnswers([{ question_id: 'x', label: 'X', type: 'evil', value: 'v' }, null, { question_id: 'y', value: '' }])).toEqual([
      { question_id: 'x', label: 'X', type: 'short_text', scope: 'order', value: 'v' },
    ])
  })
})

describe('server storage (Admin SDK only)', () => {
  beforeEach(() => {
    for (const k of Object.keys(store)) delete store[k]
  })

  const answers = web.validateRegistrationAnswers(
    QUESTIONS,
    { order: { q_level: 'Advanced' }, attendees: [{ q_ec_name: 'Jane', q_ec_phone: '5145550101' }, { q_ec_name: 'John', q_ec_phone: '5145550102' }] },
    2
  ) as Extract<web.ValidatedAnswers, { ok: true }>

  it('stages a paid order, then moves the answers onto its tickets at fulfillment (once)', async () => {
    const id = await server.stagePendingAnswers({ eventId: 'evt1', userId: 'u1', buyerEmail: 'U@X.com', answers })
    const staged = store[server.PENDING_ANSWERS_COLLECTION][id]
    expect(staged.expires_at).toBeInstanceOf(Date)
    // No nested arrays in Firestore.
    expect(Array.isArray(staged.attendees[0])).toBe(false)

    const first = await server.attachPendingAnswers({ pendingId: id, eventId: 'evt1', organizerId: 'org1', userId: 'u1', ticketIds: ['tA', 'tB'] })
    expect(first.written).toBe(2)
    expect(store[server.PENDING_ANSWERS_COLLECTION][id]).toBeUndefined()
    const a = store[server.REGISTRATION_ANSWERS_COLLECTION].tA
    expect(a).toEqual(
      expect.objectContaining({ ticket_id: 'tA', event_id: 'evt1', organizer_id: 'org1', user_id: 'u1', buyer_email: 'u@x.com', attendee_index: 0 })
    )
    expect(a.answers.map((x: any) => [x.question_id, x.label, x.value])).toEqual([
      ['q_level', 'Level', 'Advanced'],
      ['q_ec_name', 'Emergency contact name', 'Jane'],
      ['q_ec_phone', 'Emergency contact phone', '5145550101'],
    ])
    expect(store[server.REGISTRATION_ANSWERS_COLLECTION].tB.answers[1].value).toBe('John')

    // A retried webhook finds nothing staged and changes nothing.
    expect((await server.attachPendingAnswers({ pendingId: id, eventId: 'evt1', organizerId: 'org1', userId: 'u1', ticketIds: ['tA', 'tB'] })).written).toBe(0)
  })

  it('never attaches another event\'s staged answers', async () => {
    const id = await server.stagePendingAnswers({ eventId: 'evt1', userId: 'u1', answers })
    expect((await server.attachPendingAnswers({ pendingId: id, eventId: 'evt2', organizerId: 'o', userId: 'u1', ticketIds: ['t'] })).written).toBe(0)
    expect((await server.attachPendingAnswers({ pendingId: '../x', eventId: 'evt1', organizerId: 'o', userId: 'u1', ticketIds: ['t'] })).written).toBe(0)
  })

  it('the door sees only answers marked "show at the door", and only for that event', async () => {
    await server.saveAnswersForTickets({
      eventId: 'evt1',
      organizerId: 'org1',
      userId: 'u1',
      ticketIds: ['t1'],
      answers: web.validateRegistrationAnswers(
        QUESTIONS,
        { order: { q_level: 'Beginner' }, attendees: [{ q_ec_name: 'Jane', q_ec_phone: '5145550101', q_med: 'Asthma' }] },
        1
      ),
    })
    const door = await server.doorAnswersForTicket('evt1', 't1')
    expect(door.map((a: any) => a.question_id)).toEqual(['q_ec_name', 'q_ec_phone'])
    expect(await server.doorAnswersForTicket('evt2', 't1')).toEqual([])
    const all = await server.loadAnswersForEvent('evt1')
    expect(all.get('t1').map((a: any) => a.question_id)).toEqual(['q_level', 'q_ec_name', 'q_ec_phone', 'q_med'])
  })

  it('a claimed guest order hands its answers to the new account', async () => {
    await server.saveAnswersForTickets({ eventId: 'evt1', organizerId: 'o', userId: 'guest_1', ticketIds: ['g1'], answers })
    await server.reassignAnswersOwner(['g1'], 'guest_1', 'u9')
    expect(store[server.REGISTRATION_ANSWERS_COLLECTION].g1.user_id).toBe('u9')
    await server.reassignAnswersOwner(['g1'], 'guest_other', 'u10')
    expect(store[server.REGISTRATION_ANSWERS_COLLECTION].g1.user_id).toBe('u9')
  })
})

describe('privacy: firestore.rules', () => {
  const rules = read('firestore.rules')
  const block = (name: string) => {
    const start = rules.indexOf(`match /${name}/`)
    expect(start).toBeGreaterThan(-1)
    return rules.slice(start, rules.indexOf('\n    }', start))
  }

  it('answers are readable only by the registrant and the organizer side, and never client-written', () => {
    const b = block('registration_answers')
    expect(b).toMatch(/allow read: if isSignedIn\(\) && \(/)
    // Never a bare field read (a missing field denies the whole rule): .get().
    expect(b).toContain("resource.data.get('user_id', null) == request.auth.uid")
    expect(b).toContain("isEventOwner(resource.data.get('event_id', ''))")
    expect(b).toContain("canViewAttendees(resource.data.get('event_id', ''))")
    expect(b).toMatch(/allow write: if false;/)
    expect(b).not.toMatch(/allow (create|update|delete)/)
  })

  it('staged answers are server-only', () => {
    expect(block('registration_answers_pending')).toMatch(/allow read, write: if false;/)
  })

  it('the event doc carries only the questions, capped at 10, on create and update', () => {
    expect(rules).toMatch(/function registrationQuestionsShapeOk\(data\)[\s\S]*?size\(\) <= 10/)
    expect(rules.match(/registrationQuestionsShapeOk\(request\.resource\.data\)/g)).toHaveLength(2)
  })

  it('staged answers expire by TTL', () => {
    const idx = JSON.parse(read('firestore.indexes.json'))
    expect(idx.fieldOverrides).toEqual(
      expect.arrayContaining([expect.objectContaining({ collectionGroup: 'registration_answers_pending', fieldPath: 'expires_at', ttl: true })])
    )
  })

  it('answers are in the data export and deleted with the account', () => {
    expect(read('app/api/gdpr/data/route.ts')).toMatch(/from\('registration_answers'\)[\s\S]*?\.eq\('user_id', user\.id\)/)
    expect(read('app/api/gdpr/data/route.ts')).toContain('registration_answers: registrationAnswers')
    expect(read('lib/account/deletion.ts')).toMatch(/docsMatching\('registration_answers'[\s\S]*?deleteAll\(regAnswers\)/)
  })

  it('answers never ride in Stripe metadata (only the staging id)', () => {
    const route = read('app/api/create-payment-intent/route.ts')
    expect(route).toContain('[PENDING_ANSWERS_METADATA_KEY]: pendingAnswersId')
    expect(route).not.toMatch(/metadata:[\s\S]{0,4000}registrationAnswers\b(?!\.)/)
  })
})

describe('the app copy agrees with the web', () => {
  it('cleans, validates and presents the same way', () => {
    const raw = [...QUESTIONS, { id: 'bad', type: 'single_choice', label: 'x', options: ['one'] }]
    expect(mobile.normalizeQuestions(raw)).toEqual(web.normalizeQuestions(raw))
    const input = { order: { q_level: 'BEGINNER', q_diet: 'Vegan', q_dob: '2000-13-01' }, attendees: [{ q_ec_name: 'A' }] }
    expect(mobile.validateRegistrationAnswers(QUESTIONS, input, 2)).toEqual(web.validateRegistrationAnswers(QUESTIONS, input, 2))
    for (const key of web.PRESET_KEYS) {
      let i = 0
      expect(mobile.presetQuestions(key, mobile.PRESET_COPY_EN, () => `id${++i}`)).toEqual(
        web.presetQuestions(key, web.PRESET_COPY_EN, (() => {
          let j = 0
          return () => `id${++j}`
        })())
      )
    }
    expect(mobile.MAX_REGISTRATION_QUESTIONS).toBe(web.MAX_REGISTRATION_QUESTIONS)
    expect(mobile.formatAnswerValue({ type: 'yes_no', value: 'yes' }, { yes: 'Oui', no: 'Non' })).toBe('Oui')
  })

  it('the mobile copy is the web module verbatim below its header', () => {
    const body = (s: string) => s.slice(s.indexOf('export const MAX_REGISTRATION_QUESTIONS'))
    expect(body(read('mobile/lib/registrationQuestions.ts'))).toBe(body(read('lib/registration-questions/questions.ts')))
  })
})

describe('strings in every locale', () => {
  const LANGS = ['en', 'fr', 'ht']
  const enWeb = JSON.parse(read('public/locales/en/events.json')).registrationQuestions
  const enApp = require('../mobile/locales/en').default.registrationQuestions

  it.each(LANGS)('%s has every key on the web and in the app', (lang) => {
    const webDict = JSON.parse(read(`public/locales/${lang}/events.json`)).registrationQuestions
    const appDict = require(`../mobile/locales/${lang}`).default.registrationQuestions
    expect(Object.keys(webDict).sort()).toEqual(Object.keys(enWeb).sort())
    expect(Object.keys(appDict).sort()).toEqual(Object.keys(enApp).sort())
    expect(webDict.limit).toContain('{{count}}')
    expect(appDict.limit).toContain('{count}')
  })

  it('every type, scope and preset the editors show has a label', () => {
    for (const type of web.QUESTION_TYPES) expect(enWeb[`type_${type}`]).toBeTruthy()
    for (const key of web.PRESET_KEYS) expect(enApp[`preset_${key}`]).toBeTruthy()
    expect(enWeb.scope_order && enWeb.scope_attendee).toBeTruthy()
  })
})
