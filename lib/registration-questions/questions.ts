/**
 * REGISTRATION QUESTIONS: what an organizer asks people when they register
 * (an emergency contact, past experience, dietary needs, medical notes).
 *
 * WHERE THEY LIVE
 * ---------------
 *   events/{id}.registration_questions   RegistrationQuestion[] (max 10), written by
 *                                        the organizer with the event (the composers'
 *                                        client write; firestore.rules caps the list).
 *                                        Public, like the rest of the event: these are
 *                                        only the QUESTIONS.
 *   registration_answers/{ticketId}      the ANSWERS for one ticket (lib/registration-
 *                                        questions/server.ts). Server-written only; read
 *                                        by the registrant, the event's organizer side
 *                                        (owner, org admin/manager, event members with
 *                                        attendee access) and platform admins (Admin SDK).
 *   registration_answers_pending/{id}    a paid order's validated answers, staged by
 *                                        create-payment-intent BEFORE the card sheet
 *                                        opens and moved onto the tickets at
 *                                        fulfillment. Never client-readable; TTL'd.
 *
 * Every answer stores a SNAPSHOT of its question (label, type, scope), so renaming
 * or deleting a question later never changes or loses what people already said.
 * Adding a question only affects new registrations: nothing is re-asked.
 *
 * A question is asked once per ORDER (the buyer answers once) or once per
 * ATTENDEE (one answer per ticket: an emergency contact for each participant).
 *
 * Pure and dependency-free: imported by the web composer, checkout surfaces, the
 * checkout routes and fulfillment. The Expo app keeps a copy in
 * mobile/lib/registrationQuestions.ts (parity-tested).
 */

export const MAX_REGISTRATION_QUESTIONS = 10
export const QUESTION_LABEL_MAX = 200
export const QUESTION_HELP_MAX = 300
export const QUESTION_OPTION_MAX = 80
export const QUESTION_OPTIONS_MAX = 20
/** Short answers (short text, phone, email, a choice). */
export const ANSWER_SHORT_MAX = 300
/** Long text answers. */
export const ANSWER_LONG_MAX = 2000
/** No order carries answers for more attendees than this (the largest ticket cap). */
export const MAX_ANSWER_ATTENDEES = 50

export const QUESTION_ID_PATTERN = /^[A-Za-z0-9_-]{1,24}$/

export type QuestionType =
  | 'short_text'
  | 'long_text'
  | 'single_choice'
  | 'multi_choice'
  | 'yes_no'
  | 'phone'
  | 'email'
  | 'date'

export const QUESTION_TYPES: QuestionType[] = [
  'short_text',
  'long_text',
  'single_choice',
  'multi_choice',
  'yes_no',
  'phone',
  'email',
  'date',
]

/** Asked once per order, or once per ticket (each attendee). */
export type QuestionScope = 'order' | 'attendee'

export interface RegistrationQuestion {
  id: string
  type: QuestionType
  label: string
  help?: string | null
  required: boolean
  scope: QuestionScope
  /** single_choice / multi_choice only: 2..20 options. */
  options?: string[]
  /**
   * Health or similarly sensitive information (medical notes). The organizer is
   * shown a short privacy note, and the answer is flagged in every view.
   */
  sensitive?: boolean
  /** Shown to door staff when this attendee is checked in (an emergency contact). */
  show_at_door?: boolean
}

/** A buyer's answer to one question. yes_no is 'yes' | 'no'; date is YYYY-MM-DD. */
export type AnswerValue = string | string[]

/** What the client sends: order answers once, attendee answers one map per ticket. */
export interface RegistrationAnswersInput {
  order?: Record<string, unknown>
  attendees?: Array<Record<string, unknown>>
}

/** A validated answer, with a snapshot of the question it answered. */
export interface StoredAnswer {
  question_id: string
  label: string
  type: QuestionType
  scope: QuestionScope
  value: AnswerValue
  sensitive?: boolean
  show_at_door?: boolean
}

export const CHOICE_TYPES: QuestionType[] = ['single_choice', 'multi_choice']

export const isChoiceType = (type: QuestionType) => CHOICE_TYPES.includes(type)

function cleanText(raw: unknown, max: number): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, max)
}

function cleanLine(raw: unknown, max: number): string {
  return cleanText(raw, max * 2).replace(/\s+/g, ' ').trim().slice(0, max)
}

/** Words that mark health information, in the site's main languages. */
const SENSITIVE_WORDS =
  /\b(medical|medic|health|allerg|medication|medicine|condition|disabilit|diagnos|pregnan|blood|injur|asthma|diabet|epilep|m[ée]dic|sant[ée]|allergi|maladie|handicap|blessure|traitement)/i

/** Whether a question's wording looks like it asks for health information. */
export function looksSensitive(label: string, help?: string | null): boolean {
  return SENSITIVE_WORDS.test(`${label || ''} ${help || ''}`)
}

/** A fresh question id (not cryptographic: it only has to be unique per event). */
export function newQuestionId(): string {
  return `q_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`
}

/** What is wrong with one question as the organizer typed it, or null. */
export type QuestionProblem = 'label' | 'options'

export function questionProblem(q: Partial<RegistrationQuestion>): QuestionProblem | null {
  if (!cleanLine(q.label, QUESTION_LABEL_MAX)) return 'label'
  if (q.type && isChoiceType(q.type)) {
    const opts = cleanOptions(q.options)
    if (opts.length < 2) return 'options'
  }
  return null
}

function cleanOptions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const o of raw) {
    const v = cleanLine(o, QUESTION_OPTION_MAX)
    const k = v.toLowerCase()
    if (!v || seen.has(k)) continue
    seen.add(k)
    out.push(v)
    if (out.length >= QUESTION_OPTIONS_MAX) break
  }
  return out
}

/**
 * The organizer's list, cleaned for storage: trimmed text, known types, unique
 * ids, choice questions with at least two options, at most 10. Broken entries
 * (no label, a choice with fewer than two options) are dropped: the editors
 * refuse to save them first (questionProblem).
 */
export function normalizeQuestions(raw: unknown): RegistrationQuestion[] {
  if (!Array.isArray(raw)) return []
  const out: RegistrationQuestion[] = []
  const ids = new Set<string>()
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const type = QUESTION_TYPES.includes(r.type as QuestionType) ? (r.type as QuestionType) : null
    if (!type) continue
    const label = cleanLine(r.label, QUESTION_LABEL_MAX)
    if (!label) continue
    let id = typeof r.id === 'string' && QUESTION_ID_PATTERN.test(r.id) ? r.id : ''
    if (!id || ids.has(id)) {
      // A deterministic fallback, so cleaning the same list twice gives the same ids.
      let n = out.length + 1
      id = `q_${n}`
      while (ids.has(id)) id = `q_${++n}`
    }
    const q: RegistrationQuestion = {
      id,
      type,
      label,
      help: cleanText(r.help, QUESTION_HELP_MAX) || null,
      required: r.required === true,
      scope: r.scope === 'attendee' ? 'attendee' : 'order',
    }
    if (isChoiceType(type)) {
      const options = cleanOptions(r.options)
      if (options.length < 2) continue
      q.options = options
    }
    if (r.sensitive === true) q.sensitive = true
    if (r.show_at_door === true) q.show_at_door = true
    ids.add(id)
    out.push(q)
    if (out.length >= MAX_REGISTRATION_QUESTIONS) break
  }
  return out
}

/** The questions stored on an event doc. */
export function eventQuestions(event: { registration_questions?: unknown } | null | undefined): RegistrationQuestion[] {
  return normalizeQuestions(event?.registration_questions)
}

// ── Presets ────────────────────────────────────────────────────────────────

export type PresetKey = 'emergency_contact' | 'experience' | 'dietary' | 'medical'

export const PRESET_KEYS: PresetKey[] = ['emergency_contact', 'experience', 'dietary', 'medical']

/** Localized labels a preset is built from (each surface passes its own copy). */
export interface PresetCopy {
  emergencyName: string
  emergencyPhone: string
  experience: string
  experienceOptions: [string, string, string]
  dietary: string
  dietaryHelp: string
  medical: string
  medicalHelp: string
}

export const PRESET_COPY_EN: PresetCopy = {
  emergencyName: 'Emergency contact name',
  emergencyPhone: 'Emergency contact phone',
  experience: 'Previous experience',
  experienceOptions: ['None, first time', 'Some experience', 'Experienced'],
  dietary: 'Dietary needs',
  dietaryHelp: 'Allergies, vegetarian, halal…',
  medical: 'Medical notes',
  medicalHelp: 'Anything the team should know to keep you safe.',
}

/**
 * The question(s) a preset adds. The emergency contact is two questions (name +
 * phone), asked per attendee and shown at the door.
 */
export function presetQuestions(key: PresetKey, copy: PresetCopy = PRESET_COPY_EN, makeId = newQuestionId): RegistrationQuestion[] {
  switch (key) {
    case 'emergency_contact':
      return [
        { id: makeId(), type: 'short_text', label: copy.emergencyName, help: null, required: true, scope: 'attendee', show_at_door: true },
        { id: makeId(), type: 'phone', label: copy.emergencyPhone, help: null, required: true, scope: 'attendee', show_at_door: true },
      ]
    case 'experience':
      return [
        {
          id: makeId(),
          type: 'single_choice',
          label: copy.experience,
          help: null,
          required: false,
          scope: 'attendee',
          options: [...copy.experienceOptions],
        },
      ]
    case 'dietary':
      return [{ id: makeId(), type: 'short_text', label: copy.dietary, help: copy.dietaryHelp, required: false, scope: 'attendee' }]
    case 'medical':
      return [
        {
          id: makeId(),
          type: 'long_text',
          label: copy.medical,
          help: copy.medicalHelp,
          required: false,
          scope: 'attendee',
          sensitive: true,
          // Not shown at the door by default: door staff (Tikèm's door crew
          // included) never see health details unless the organizer opts in.
          show_at_door: false,
        },
      ]
  }
}

// ── Answers ────────────────────────────────────────────────────────────────

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

export function isValidPhone(v: string): boolean {
  if (!/^[+\d\s().\-]+$/.test(v)) return false
  const digits = v.replace(/\D/g, '')
  return digits.length >= 6 && digits.length <= 20
}

export function isValidDate(v: string): boolean {
  const m = DATE_RE.exec(v)
  if (!m) return false
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1) return false
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate()
  return d <= days
}

export type AnswerProblem = 'required' | 'invalid' | 'too_long'

/**
 * One answer, cleaned: the stored value, null when unanswered, or a problem.
 * Choices must be among the question's options (matched case-insensitively and
 * stored in the organizer's spelling).
 */
export function cleanAnswer(
  q: RegistrationQuestion,
  raw: unknown
): { ok: true; value: AnswerValue | null } | { ok: false; problem: AnswerProblem } {
  const missing = (): { ok: true; value: null } | { ok: false; problem: 'required' } =>
    q.required ? { ok: false, problem: 'required' } : { ok: true, value: null }

  if (q.type === 'multi_choice') {
    const list = Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw]
    const picked: string[] = []
    for (const item of list) {
      const v = cleanLine(item, QUESTION_OPTION_MAX).toLowerCase()
      if (!v) continue
      const match = (q.options || []).find((o) => o.toLowerCase() === v)
      if (!match) return { ok: false, problem: 'invalid' }
      if (!picked.includes(match)) picked.push(match)
    }
    return picked.length === 0 ? missing() : { ok: true, value: picked }
  }

  if (Array.isArray(raw) || (raw !== null && typeof raw === 'object')) return { ok: false, problem: 'invalid' }
  if (typeof raw === 'boolean' && q.type === 'yes_no') raw = raw ? 'yes' : 'no'
  const max = q.type === 'long_text' ? ANSWER_LONG_MAX : ANSWER_SHORT_MAX
  const rawText = String(raw ?? '')
  const text = q.type === 'long_text' ? cleanText(rawText, max + 1) : cleanLine(rawText, max + 1)
  if (!text) return missing()
  if (text.length > max) return { ok: false, problem: 'too_long' }

  switch (q.type) {
    case 'single_choice': {
      const match = (q.options || []).find((o) => o.toLowerCase() === text.toLowerCase())
      return match ? { ok: true, value: match } : { ok: false, problem: 'invalid' }
    }
    case 'yes_no': {
      const v = text.toLowerCase()
      return v === 'yes' || v === 'no' ? { ok: true, value: v } : { ok: false, problem: 'invalid' }
    }
    case 'phone':
      return isValidPhone(text) ? { ok: true, value: text } : { ok: false, problem: 'invalid' }
    case 'email':
      return EMAIL_RE.test(text) ? { ok: true, value: text.toLowerCase() } : { ok: false, problem: 'invalid' }
    case 'date':
      return isValidDate(text) ? { ok: true, value: text } : { ok: false, problem: 'invalid' }
    default:
      return { ok: true, value: text }
  }
}

function snapshot(q: RegistrationQuestion, value: AnswerValue): StoredAnswer {
  return {
    question_id: q.id,
    label: q.label,
    type: q.type,
    scope: q.scope,
    value,
    ...(q.sensitive ? { sensitive: true } : {}),
    ...(q.show_at_door ? { show_at_door: true } : {}),
  }
}

export interface AnswerError {
  questionId: string
  /** Which attendee (0-based ticket slot) for a per-attendee question; null for the order. */
  attendeeIndex: number | null
  problem: AnswerProblem
}

export type ValidatedAnswers =
  | {
      ok: true
      /** Answers asked once for the whole order. */
      order: StoredAnswer[]
      /** One list per ticket, in ticket order. */
      attendees: StoredAnswer[][]
      /** Whether anything at all was answered. */
      any: boolean
    }
  | { ok: false; code: 'registration_answers_invalid'; error: string; errors: AnswerError[] }

/**
 * The SERVER check (also run by the clients before they submit): every required
 * question answered, for the order and for each of `quantity` tickets, and every
 * answer valid for its type. Answers to questions the event no longer has are
 * ignored; questions added after a registration only apply to new ones.
 */
export function validateRegistrationAnswers(
  questions: RegistrationQuestion[],
  input: unknown,
  quantity: number
): ValidatedAnswers {
  const errors: AnswerError[] = []
  const src = (input && typeof input === 'object' ? input : {}) as RegistrationAnswersInput
  const orderSrc = src.order && typeof src.order === 'object' && !Array.isArray(src.order) ? src.order : {}
  const attendeeSrc = Array.isArray(src.attendees) ? src.attendees : []
  const n = Math.max(0, Math.min(MAX_ANSWER_ATTENDEES, Math.floor(Number(quantity) || 0)))

  const order: StoredAnswer[] = []
  const attendees: StoredAnswer[][] = Array.from({ length: n }, () => [])
  for (const q of questions) {
    if (q.scope === 'order') {
      const r = cleanAnswer(q, (orderSrc as Record<string, unknown>)[q.id])
      if (!r.ok) errors.push({ questionId: q.id, attendeeIndex: null, problem: r.problem })
      else if (r.value !== null) order.push(snapshot(q, r.value))
      continue
    }
    for (let i = 0; i < n; i++) {
      const row = attendeeSrc[i]
      const map = row && typeof row === 'object' && !Array.isArray(row) ? (row as Record<string, unknown>) : {}
      const r = cleanAnswer(q, map[q.id])
      if (!r.ok) errors.push({ questionId: q.id, attendeeIndex: i, problem: r.problem })
      else if (r.value !== null) attendees[i].push(snapshot(q, r.value))
    }
  }
  if (errors.length > 0) {
    const first = errors[0]
    return {
      ok: false,
      code: 'registration_answers_invalid',
      error:
        first.problem === 'required'
          ? 'Please answer every required registration question.'
          : 'One of your registration answers is not valid.',
      errors,
    }
  }
  return { ok: true, order, attendees, any: order.length > 0 || attendees.some((a) => a.length > 0) }
}

/** The answers that belong on ticket `index` of an order: the order's, then its own. */
export function answersForTicket(validated: { order: StoredAnswer[]; attendees: StoredAnswer[][] }, index: number): StoredAnswer[] {
  return [...validated.order, ...(validated.attendees[index] || [])]
}

/** A stored value as one line of text ('yes'/'no' through `yesNo`, lists joined). */
export function formatAnswerValue(a: Pick<StoredAnswer, 'type' | 'value'>, yesNo?: { yes: string; no: string }): string {
  if (Array.isArray(a.value)) return a.value.join(', ')
  if (a.type === 'yes_no' && yesNo) return a.value === 'yes' ? yesNo.yes : a.value === 'no' ? yesNo.no : String(a.value)
  return String(a.value ?? '')
}

// ── Organizer views ────────────────────────────────────────────────────────

export interface AnswerColumn {
  /** `${question_id}|${label}`: a renamed question keeps its old answers under the old text. */
  key: string
  questionId: string
  label: string
  sensitive: boolean
}

export const answerColumnKey = (questionId: string, label: string) => `${questionId}|${label}`

/**
 * One column per question for the attendee list and exports: the event's
 * current questions first, in their order, then any question that was renamed
 * or deleted since but still has answers, under the label people answered.
 */
export function answerColumns(current: RegistrationQuestion[], answerLists: StoredAnswer[][]): AnswerColumn[] {
  const cols: AnswerColumn[] = []
  const seen = new Set<string>()
  for (const q of current) {
    const key = answerColumnKey(q.id, q.label)
    if (seen.has(key)) continue
    seen.add(key)
    cols.push({ key, questionId: q.id, label: q.label, sensitive: q.sensitive === true })
  }
  for (const list of answerLists) {
    for (const a of list || []) {
      const key = answerColumnKey(a.question_id, a.label)
      if (seen.has(key)) continue
      seen.add(key)
      cols.push({ key, questionId: a.question_id, label: a.label, sensitive: a.sensitive === true })
    }
  }
  return cols
}

/** A ticket's answers keyed by column. */
export function answersByColumn(list: StoredAnswer[] | null | undefined, yesNo?: { yes: string; no: string }): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of list || []) out[answerColumnKey(a.question_id, a.label)] = formatAnswerValue(a, yesNo)
  return out
}

/** Read a stored answer list defensively (Firestore data). */
export function readStoredAnswers(raw: unknown): StoredAnswer[] {
  if (!Array.isArray(raw)) return []
  const out: StoredAnswer[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const a = r as Record<string, unknown>
    const type = QUESTION_TYPES.includes(a.type as QuestionType) ? (a.type as QuestionType) : 'short_text'
    const value = Array.isArray(a.value) ? a.value.map((v) => String(v)) : String(a.value ?? '')
    if (!a.question_id || (Array.isArray(value) ? value.length === 0 : !value)) continue
    out.push({
      question_id: String(a.question_id),
      label: String(a.label || ''),
      type,
      scope: a.scope === 'attendee' ? 'attendee' : 'order',
      value,
      ...(a.sensitive === true ? { sensitive: true } : {}),
      ...(a.show_at_door === true ? { show_at_door: true } : {}),
    })
  }
  return out
}

/**
 * The registration answers a door check-in may show. Only answers the organizer
 * marked "show at the door"; health answers (sensitive) only to a caller who
 * may see the attendee list (owner, org admin/manager, platform admin, a staff
 * seat granted viewAttendees). Plain door staff and Tikèm's door crew never get
 * them, even when the organizer ticked "show at the door".
 */
export function doorVisibleAnswers<T extends { show_at_door?: boolean; sensitive?: boolean }>(
  answers: T[] | null | undefined,
  canViewAttendees: boolean
): T[] {
  return (answers || []).filter((a) => a.show_at_door === true && (a.sensitive !== true || canViewAttendees === true))
}
