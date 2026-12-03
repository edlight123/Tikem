'use client'

/**
 * The organizer's registration questions, asked at checkout BEFORE payment (or
 * the free claim), so the card sheet, Apple Pay and Google Pay are never held
 * up. Order questions are asked once; attendee questions once per ticket.
 * Validated with the same function the server runs
 * (lib/registration-questions/questions.ts validateRegistrationAnswers).
 */
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'
import {
  validateRegistrationAnswers,
  type AnswerError,
  type RegistrationAnswersInput,
  type RegistrationQuestion,
} from '@/lib/registration-questions/questions'

const inputClass =
  'w-full rounded-xl bg-white/[0.06] px-4 py-3 text-[16px] text-white placeholder-white/35 focus:outline-none focus:ring-2 focus:ring-brand-400/50 disabled:opacity-50'

type Draft = Record<string, string | string[]>

export default function RegistrationQuestionsForm({
  questions,
  quantity,
  initial,
  busy = false,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  questions: RegistrationQuestion[]
  quantity: number
  initial?: RegistrationAnswersInput | null
  busy?: boolean
  submitLabel?: string
  onSubmit: (answers: RegistrationAnswersInput) => void
  onCancel?: () => void
}) {
  const { t } = useTranslation('events')
  const orderQs = questions.filter((q) => q.scope === 'order')
  const attendeeQs = questions.filter((q) => q.scope === 'attendee')
  const slots = attendeeQs.length > 0 ? Math.max(1, quantity) : 0
  const [order, setOrder] = useState<Draft>(() => ({ ...((initial?.order as Draft) || {}) }))
  const [attendees, setAttendees] = useState<Draft[]>(() =>
    Array.from({ length: slots }, (_, i) => ({ ...(((initial?.attendees || [])[i] as Draft) || {}) }))
  )
  const [errors, setErrors] = useState<AnswerError[]>([])

  const errorFor = (questionId: string, attendeeIndex: number | null) =>
    errors.find((e) => e.questionId === questionId && e.attendeeIndex === attendeeIndex) || null

  const problemText = (q: RegistrationQuestion, e: AnswerError) => {
    if (e.problem === 'required') return t('registrationQuestions.errRequired', { defaultValue: 'Please answer this question.' })
    if (e.problem === 'too_long') return t('registrationQuestions.errTooLong', { defaultValue: 'This answer is too long.' })
    if (q.type === 'phone') return t('registrationQuestions.errPhone', { defaultValue: 'Enter a valid phone number.' })
    if (q.type === 'email') return t('registrationQuestions.errEmail', { defaultValue: 'Enter a valid email.' })
    if (q.type === 'date') return t('registrationQuestions.errDate', { defaultValue: 'Enter a valid date.' })
    return t('registrationQuestions.errInvalid', { defaultValue: 'This answer is not valid.' })
  }

  const payload = useMemo<RegistrationAnswersInput>(() => ({ order, attendees }), [order, attendees])

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const result = validateRegistrationAnswers(questions, payload, slots || quantity)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors([])
    onSubmit(payload)
  }

  const field = (q: RegistrationQuestion, value: string | string[] | undefined, set: (v: string | string[]) => void, slot: number | null) => {
    const id = `rq-${q.id}-${slot ?? 'o'}`
    const err = errorFor(q.id, slot)
    const describedBy = [q.help ? `${id}-help` : '', err ? `${id}-err` : ''].filter(Boolean).join(' ') || undefined
    const str = typeof value === 'string' ? value : ''
    let control: React.ReactNode
    switch (q.type) {
      case 'long_text':
        control = (
          <textarea id={id} className={`${inputClass} min-h-[88px]`} value={str} aria-invalid={!!err} aria-describedby={describedBy} onChange={(e) => set(e.target.value)} />
        )
        break
      case 'single_choice':
      case 'yes_no': {
        const options =
          q.type === 'yes_no'
            ? [
                { v: 'yes', l: t('registrationQuestions.yes', { defaultValue: 'Yes' }) },
                { v: 'no', l: t('registrationQuestions.no', { defaultValue: 'No' }) },
              ]
            : (q.options || []).map((o) => ({ v: o, l: o }))
        control = (
          <div role="radiogroup" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="flex flex-wrap gap-2">
            {options.map((o) => (
              <button
                key={o.v}
                type="button"
                role="radio"
                aria-checked={str === o.v}
                onClick={() => set(str === o.v && !q.required ? '' : o.v)}
                className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                  str === o.v ? 'bg-emerald text-paper' : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.12]'
                }`}
              >
                {o.l}
              </button>
            ))}
          </div>
        )
        break
      }
      case 'multi_choice': {
        const list = Array.isArray(value) ? value : []
        control = (
          <div role="group" aria-labelledby={`${id}-label`} aria-describedby={describedBy} className="flex flex-wrap gap-2">
            {(q.options || []).map((o) => {
              const on = list.includes(o)
              return (
                <button
                  key={o}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  onClick={() => set(on ? list.filter((x) => x !== o) : [...list, o])}
                  className={`rounded-full px-4 py-2 text-sm font-medium transition-colors ${
                    on ? 'bg-emerald text-paper' : 'bg-white/[0.07] text-white/80 hover:bg-white/[0.12]'
                  }`}
                >
                  {o}
                </button>
              )
            })}
          </div>
        )
        break
      }
      default:
        control = (
          <input
            id={id}
            className={inputClass}
            type={q.type === 'email' ? 'email' : q.type === 'phone' ? 'tel' : q.type === 'date' ? 'date' : 'text'}
            inputMode={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : undefined}
            autoComplete={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : 'off'}
            value={str}
            aria-invalid={!!err}
            aria-describedby={describedBy}
            onChange={(e) => set(e.target.value)}
          />
        )
    }
    return (
      <div key={id}>
        <label id={`${id}-label`} htmlFor={id} className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-white/85">
          {q.sensitive && <Lock className="h-3.5 w-3.5 text-white/50" aria-hidden="true" />}
          <span>{q.label}</span>
          <span className="text-xs font-normal text-white/50">
            {q.required
              ? t('registrationQuestions.requiredMark', { defaultValue: 'Required' })
              : t('registrationQuestions.optional', { defaultValue: 'Optional' })}
          </span>
        </label>
        {q.help && (
          <p id={`${id}-help`} className="mb-1.5 text-xs text-white/55">
            {q.help}
          </p>
        )}
        {control}
        {err && (
          <p id={`${id}-err`} role="alert" className="mt-1 text-xs text-red-300">
            {problemText(q, err)}
          </p>
        )}
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <p className="text-sm text-white/65">
        {t('registrationQuestions.formSubtitle', { defaultValue: 'Only the organizer and their team see your answers.' })}
      </p>

      {orderQs.length > 0 && (
        <section className="space-y-4">
          {slots > 0 && (
            <p className="text-xs font-semibold uppercase tracking-wider text-white/55">
              {t('registrationQuestions.forOrder', { defaultValue: 'Your order' })}
            </p>
          )}
          {orderQs.map((q) => field(q, order[q.id], (v) => setOrder((prev) => ({ ...prev, [q.id]: v })), null))}
        </section>
      )}

      {Array.from({ length: slots }, (_, i) => (
        <section key={i} className="space-y-4 rounded-2xl bg-white/[0.035] p-4">
          {slots > 1 && (
            <p className="text-xs font-semibold uppercase tracking-wider text-white/55">
              {t('registrationQuestions.attendeeN', { n: i + 1, defaultValue: 'Attendee {{n}}' })}
            </p>
          )}
          {attendeeQs.map((q) =>
            field(
              q,
              attendees[i]?.[q.id],
              (v) => setAttendees((prev) => prev.map((row, j) => (j === i ? { ...row, [q.id]: v } : row))),
              i
            )
          )}
        </section>
      ))}

      <button
        type="submit"
        disabled={busy}
        className="block h-12 w-full rounded bg-emerald px-5 text-center font-semibold text-paper transition-colors hover:bg-emerald/90 disabled:opacity-50"
      >
        {submitLabel || t('registrationQuestions.continue', { defaultValue: 'Continue' })}
      </button>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="h-12 w-full rounded bg-white/[0.07] px-4 font-medium text-white hover:bg-white/[0.12] disabled:opacity-50"
        >
          {t('registrationQuestions.back', { defaultValue: 'Back' })}
        </button>
      )}
    </form>
  )
}
