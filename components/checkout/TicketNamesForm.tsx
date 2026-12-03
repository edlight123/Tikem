'use client'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cleanFullName, isFullName } from '@/lib/guest/full-name-rules'
import type { HolderNameLine } from '@/lib/tickets/holder-names'

/** One ticket of the order: which tier it is, for the label. */
export interface TicketSlot {
  tierId: string
  tierName: string
}

interface TicketNamesFormProps {
  slots: TicketSlot[]
  /** Ticket 1 starts with the buyer's name; they can change it. */
  buyerName?: string | null
  /** Names typed earlier for this same order (going back and forth keeps them). */
  initial?: HolderNameLine[] | null
  onSubmit: (names: HolderNameLine[]) => void
  onCancel?: () => void
}

const inputClass =
  'w-full rounded-xl bg-white/[0.06] px-4 py-3 text-[16px] text-white placeholder-white/35 focus:outline-none focus:ring-2 focus:ring-brand-400/50 disabled:opacity-50'

/**
 * A first and last name for every ticket of a multi-ticket order, so the door
 * and the organizer's list know who each ticket is for (lib/tickets/holder-names).
 */
export default function TicketNamesForm({ slots, buyerName, initial, onSubmit, onCancel }: TicketNamesFormProps) {
  const { t } = useTranslation('events')
  const [names, setNames] = useState<string[]>(() =>
    slots.map((_, i) => initial?.[i]?.name || (i === 0 ? cleanFullName(buyerName || '') : ''))
  )
  const [tried, setTried] = useState(false)

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (!names.every((n) => isFullName(n))) return
    onSubmit(slots.map((s, i) => ({ tierId: s.tierId, name: cleanFullName(names[i]) })))
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <p className="text-sm text-white/65">
        {t('ticketNames.subtitle', { defaultValue: 'Who is each ticket for? The names show on the guest list at the door.' })}
      </p>
      {slots.map((slot, i) => {
        const id = `ticket-name-${i}`
        const bad = tried && !isFullName(names[i])
        return (
          <div key={i}>
            <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-white/85">
              {t('ticketNames.label', { n: i + 1, defaultValue: 'Ticket {{n}}' })}
              {slot.tierName ? <span className="font-normal text-white/50"> · {slot.tierName}</span> : null}
            </label>
            <input
              id={id}
              className={inputClass}
              value={names[i]}
              onChange={(e) => setNames((prev) => prev.map((v, j) => (j === i ? e.target.value : v)))}
              placeholder={t('ticketNames.placeholder', { defaultValue: 'First and last name' })}
              autoComplete={i === 0 ? 'name' : 'off'}
              maxLength={80}
              aria-invalid={bad || undefined}
              aria-describedby={bad ? `${id}-err` : undefined}
            />
            {bad && (
              <p id={`${id}-err`} role="alert" className="mt-1 text-xs text-red-600">
                {t('ticketNames.required', { defaultValue: 'Add a first and last name.' })}
              </p>
            )}
          </div>
        )
      })}
      <button
        type="submit"
        className="block h-12 w-full rounded bg-emerald px-5 text-center font-semibold text-paper transition-colors hover:bg-emerald/90"
      >
        {t('ticketNames.continue', { defaultValue: 'Continue' })}
      </button>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="h-12 w-full rounded bg-white/[0.07] px-4 font-medium text-white hover:bg-white/[0.12]"
        >
          {t('ticketNames.back', { defaultValue: 'Back' })}
        </button>
      )}
    </form>
  )
}
