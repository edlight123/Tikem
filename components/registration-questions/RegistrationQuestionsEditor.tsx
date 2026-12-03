'use client'

/**
 * The composer's "Registration questions" section: what to ask people when they
 * register (lib/registration-questions/questions.ts). Compact cards; tap one to
 * edit it in place. Ready-made presets add an emergency contact, previous
 * experience, dietary needs or medical notes in one tap. The parent owns the
 * list and saves it with the event (events.registration_questions).
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ChevronDown, Lock, Plus, Trash2, X } from 'lucide-react'
import {
  MAX_REGISTRATION_QUESTIONS,
  PRESET_KEYS,
  QUESTION_HELP_MAX,
  QUESTION_LABEL_MAX,
  QUESTION_OPTION_MAX,
  QUESTION_OPTIONS_MAX,
  QUESTION_TYPES,
  isChoiceType,
  looksSensitive,
  newQuestionId,
  presetQuestions,
  questionProblem,
  type PresetCopy,
  type PresetKey,
  type QuestionType,
  type RegistrationQuestion,
} from '@/lib/registration-questions/questions'

const inputCls =
  'w-full rounded-lg bg-white/[0.06] px-3 py-2.5 text-sm text-white placeholder:text-white/35 outline-none focus:bg-white/[0.1]'
const labelCls = 'mb-1.5 block text-xs font-medium text-white/60'
const chipCls = (on: boolean) =>
  `rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
    on ? 'bg-emerald text-paper' : 'bg-white/[0.07] text-white/70 hover:bg-white/[0.12]'
  }`

export function usePresetCopy(): PresetCopy {
  const { t } = useTranslation('events')
  return {
    emergencyName: t('registrationQuestions.presetEmergencyName', { defaultValue: 'Emergency contact name' }),
    emergencyPhone: t('registrationQuestions.presetEmergencyPhone', { defaultValue: 'Emergency contact phone' }),
    experience: t('registrationQuestions.preset_experience', { defaultValue: 'Previous experience' }),
    experienceOptions: [
      t('registrationQuestions.presetExperience1', { defaultValue: 'None, first time' }),
      t('registrationQuestions.presetExperience2', { defaultValue: 'Some experience' }),
      t('registrationQuestions.presetExperience3', { defaultValue: 'Experienced' }),
    ],
    dietary: t('registrationQuestions.preset_dietary', { defaultValue: 'Dietary needs' }),
    dietaryHelp: t('registrationQuestions.presetDietaryHelp', { defaultValue: 'Allergies, vegetarian, halal…' }),
    medical: t('registrationQuestions.preset_medical', { defaultValue: 'Medical notes' }),
    medicalHelp: t('registrationQuestions.presetMedicalHelp', { defaultValue: 'Anything the team should know to keep you safe.' }),
  }
}

export default function RegistrationQuestionsEditor({
  value,
  onChange,
  hasRegistrations = false,
}: {
  value: RegistrationQuestion[]
  onChange: (next: RegistrationQuestion[]) => void
  /** The event already has tickets out: say that changes only apply to new registrations. */
  hasRegistrations?: boolean
}) {
  const { t } = useTranslation('events')
  const copy = usePresetCopy()
  const [openId, setOpenId] = useState<string | null>(null)
  const [optionDraft, setOptionDraft] = useState('')
  const full = value.length >= MAX_REGISTRATION_QUESTIONS

  const update = (id: string, patch: Partial<RegistrationQuestion>) =>
    onChange(value.map((q) => (q.id === id ? { ...q, ...patch } : q)))
  const remove = (id: string) => onChange(value.filter((q) => q.id !== id))
  const move = (index: number, delta: number) => {
    const to = index + delta
    if (to < 0 || to >= value.length) return
    const next = value.slice()
    const [item] = next.splice(index, 1)
    next.splice(to, 0, item)
    onChange(next)
  }
  const add = () => {
    if (full) return
    const q: RegistrationQuestion = { id: newQuestionId(), type: 'short_text', label: '', help: null, required: false, scope: 'order' }
    onChange([...value, q])
    setOpenId(q.id)
  }
  const addPreset = (key: PresetKey) => {
    const room = MAX_REGISTRATION_QUESTIONS - value.length
    const qs = presetQuestions(key, copy).slice(0, Math.max(0, room))
    if (qs.length === 0) return
    onChange([...value, ...qs])
  }
  const setType = (q: RegistrationQuestion, type: QuestionType) => {
    const patch: Partial<RegistrationQuestion> = { type }
    if (isChoiceType(type) && !(q.options && q.options.length)) patch.options = []
    if (!isChoiceType(type)) patch.options = undefined
    update(q.id, patch)
  }
  const setLabel = (q: RegistrationQuestion, label: string) => {
    // Health wording turns the privacy flag on (the organizer can still turn it off).
    const patch: Partial<RegistrationQuestion> = { label: label.slice(0, QUESTION_LABEL_MAX) }
    if (!q.sensitive && looksSensitive(label, q.help)) patch.sensitive = true
    update(q.id, patch)
  }

  const typeLabel = (type: QuestionType) =>
    t(`registrationQuestions.type_${type}`, {
      defaultValue: {
        short_text: 'Short answer',
        long_text: 'Paragraph',
        single_choice: 'One choice',
        multi_choice: 'Several choices',
        yes_no: 'Yes / No',
        phone: 'Phone',
        email: 'Email',
        date: 'Date',
      }[type],
    })
  const problemText = (p: 'label' | 'options') =>
    p === 'label'
      ? t('registrationQuestions.problem_label', { defaultValue: 'Write the question.' })
      : t('registrationQuestions.problem_options', { defaultValue: 'Add at least two choices.' })
  const presetLabel = (key: PresetKey) =>
    t(`registrationQuestions.preset_${key}`, {
      defaultValue: { emergency_contact: 'Emergency contact', experience: 'Previous experience', dietary: 'Dietary needs', medical: 'Medical notes' }[key],
    })

  return (
    <div className="space-y-3">
      {value.length === 0 && (
        <p className="text-sm text-white/55">
          {t('registrationQuestions.empty', { defaultValue: 'No questions yet. People register with just their name and email.' })}
        </p>
      )}
      {hasRegistrations && value.length > 0 && (
        <p className="text-xs text-white/50">
          {t('registrationQuestions.afterSalesNote', {
            defaultValue: 'Changes apply to new registrations. Answers already given keep their original question.',
          })}
        </p>
      )}

      {value.map((q, index) => {
        const open = openId === q.id
        const problem = questionProblem(q)
        return (
          <div key={q.id} className="rounded-xl bg-white/[0.04]">
            <button
              type="button"
              onClick={() => {
                setOpenId(open ? null : q.id)
                setOptionDraft('')
              }}
              aria-expanded={open}
              className="flex w-full items-center gap-3 px-3 py-2.5 text-start"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-white">
                  {q.label || t('registrationQuestions.question', { defaultValue: 'Question' })}
                </span>
                <span className="block truncate text-xs text-white/55">
                  {[
                    typeLabel(q.type),
                    q.scope === 'attendee'
                      ? t('registrationQuestions.scope_attendee', { defaultValue: 'For each attendee' })
                      : t('registrationQuestions.scope_order', { defaultValue: 'Once per order' }),
                    q.required ? t('registrationQuestions.required', { defaultValue: 'Required' }) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {problem && <span className="mt-0.5 block text-xs text-amber-600">{problemText(problem)}</span>}
              </span>
              {q.sensitive && <Lock className="h-4 w-4 shrink-0 text-white/50" aria-hidden="true" />}
              <ChevronDown className={`h-4 w-4 shrink-0 text-white/50 transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>

            {open && (
              <div className="space-y-4 px-3 pb-3 pt-1">
                <label className="block">
                  <span className={labelCls}>{t('registrationQuestions.question', { defaultValue: 'Question' })}</span>
                  <input
                    className={inputCls}
                    value={q.label}
                    maxLength={QUESTION_LABEL_MAX}
                    placeholder={t('registrationQuestions.questionPlaceholder', { defaultValue: 'What do you want to ask?' })}
                    onChange={(e) => setLabel(q, e.target.value)}
                  />
                </label>
                <label className="block">
                  <span className={labelCls}>{t('registrationQuestions.help', { defaultValue: 'Helper text (optional)' })}</span>
                  <input
                    className={inputCls}
                    value={q.help || ''}
                    maxLength={QUESTION_HELP_MAX}
                    onChange={(e) => update(q.id, { help: e.target.value || null })}
                  />
                </label>

                <div>
                  <span className={labelCls}>{t('registrationQuestions.type', { defaultValue: 'Answer type' })}</span>
                  <div role="radiogroup" className="flex flex-wrap gap-1.5">
                    {QUESTION_TYPES.map((type) => (
                      <button
                        key={type}
                        type="button"
                        role="radio"
                        aria-checked={q.type === type}
                        onClick={() => setType(q, type)}
                        className={chipCls(q.type === type)}
                      >
                        {typeLabel(type)}
                      </button>
                    ))}
                  </div>
                </div>

                {isChoiceType(q.type) && (
                  <div>
                    <span className={labelCls}>{t('registrationQuestions.options', { defaultValue: 'Choices' })}</span>
                    {(q.options || []).length > 0 && (
                      <div className="mb-2 flex flex-wrap gap-1.5">
                        {(q.options || []).map((o) => (
                          <span key={o} className="inline-flex items-center gap-1 rounded-full bg-white/[0.08] py-1 pl-3 pr-1 text-xs font-medium text-white">
                            {o}
                            <button
                              type="button"
                              aria-label={`${t('registrationQuestions.remove', { defaultValue: 'Remove' })} ${o}`}
                              onClick={() => update(q.id, { options: (q.options || []).filter((x) => x !== o) })}
                              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-white/50 hover:bg-white/[0.1] hover:text-white"
                            >
                              <X className="h-3 w-3" aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-2">
                      <input
                        className={inputCls}
                        value={optionDraft}
                        maxLength={QUESTION_OPTION_MAX}
                        placeholder={t('registrationQuestions.optionPlaceholder', { defaultValue: 'Add a choice' })}
                        onChange={(e) => setOptionDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter') return
                          e.preventDefault()
                          const v = optionDraft.trim()
                          if (!v || (q.options || []).some((x) => x.toLowerCase() === v.toLowerCase())) return
                          update(q.id, { options: [...(q.options || []), v].slice(0, QUESTION_OPTIONS_MAX) })
                          setOptionDraft('')
                        }}
                      />
                      <button
                        type="button"
                        disabled={!optionDraft.trim() || (q.options || []).length >= QUESTION_OPTIONS_MAX}
                        onClick={() => {
                          const v = optionDraft.trim()
                          if (!v || (q.options || []).some((x) => x.toLowerCase() === v.toLowerCase())) return
                          update(q.id, { options: [...(q.options || []), v].slice(0, QUESTION_OPTIONS_MAX) })
                          setOptionDraft('')
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white/[0.08] px-3 text-sm font-medium text-white hover:bg-white/[0.12] disabled:opacity-40"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        {t('registrationQuestions.optionAdd', { defaultValue: 'Add' })}
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <span className={labelCls}>{t('registrationQuestions.scope', { defaultValue: 'Ask' })}</span>
                  <div role="radiogroup" className="flex flex-wrap gap-1.5">
                    {(['order', 'attendee'] as const).map((scope) => (
                      <button
                        key={scope}
                        type="button"
                        role="radio"
                        aria-checked={q.scope === scope}
                        onClick={() => update(q.id, { scope })}
                        className={chipCls(q.scope === scope)}
                      >
                        {scope === 'attendee'
                          ? t('registrationQuestions.scope_attendee', { defaultValue: 'For each attendee' })
                          : t('registrationQuestions.scope_order', { defaultValue: 'Once per order' })}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  {(
                    [
                      ['required', t('registrationQuestions.required', { defaultValue: 'Required' })],
                      ['show_at_door', t('registrationQuestions.showAtDoor', { defaultValue: 'Show at check-in' })],
                      ['sensitive', t('registrationQuestions.sensitive', { defaultValue: 'Health information' })],
                    ] as const
                  ).map(([field, label]) => (
                    <label key={field} className="flex items-center gap-2 text-sm text-white/80">
                      <input
                        type="checkbox"
                        className="h-4 w-4 accent-emerald"
                        checked={q[field] === true}
                        onChange={(e) => update(q.id, { [field]: e.target.checked } as Partial<RegistrationQuestion>)}
                      />
                      {label}
                    </label>
                  ))}
                </div>

                {q.sensitive && (
                  <p className="flex gap-2 rounded-lg bg-white/[0.04] px-3 py-2 text-xs text-white/65">
                    <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {t('registrationQuestions.privacyNote', {
                      defaultValue:
                        'Health details are private: only you, your team with attendee access and the attendee can see them. Ask only for what you need.',
                    })}
                  </p>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                    aria-label={t('registrationQuestions.moveUp', { defaultValue: 'Move up' })}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.06] text-white/70 hover:bg-white/[0.1] disabled:opacity-30"
                  >
                    <ArrowUp className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => move(index, 1)}
                    disabled={index === value.length - 1}
                    aria-label={t('registrationQuestions.moveDown', { defaultValue: 'Move down' })}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg bg-white/[0.06] text-white/70 hover:bg-white/[0.1] disabled:opacity-30"
                  >
                    <ArrowDown className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <span className="flex-1" />
                  <button
                    type="button"
                    onClick={() => remove(q.id)}
                    className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium text-red-300 hover:bg-red-500/10"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                    {t('registrationQuestions.remove', { defaultValue: 'Remove' })}
                  </button>
                </div>
              </div>
            )}
          </div>
        )
      })}

      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={add}
          disabled={full}
          className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/[0.12] disabled:opacity-40"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          {t('registrationQuestions.add', { defaultValue: 'Add a question' })}
        </button>
        {PRESET_KEYS.map((key) => (
          <button
            key={key}
            type="button"
            onClick={() => addPreset(key)}
            disabled={full}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-white/75 hover:bg-white/[0.1] disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {presetLabel(key)}
          </button>
        ))}
      </div>
      {full && (
        <p className="text-xs text-white/50">
          {t('registrationQuestions.limit', { count: MAX_REGISTRATION_QUESTIONS, defaultValue: 'Up to {{count}} questions.' })}
        </p>
      )}
    </div>
  )
}
