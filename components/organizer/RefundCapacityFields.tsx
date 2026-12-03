'use client'

/**
 * The event composer's refund policy and event-wide capacity
 * (lib/tickets/refundPolicy.ts, lib/events/capacityTotal.ts). Controlled: the
 * composer owns the draft and the typed capacity, and refuses to save while
 * either is invalid (the same rule firestore.rules applies).
 */
import { useTranslation } from 'react-i18next'
import { Plus, X } from 'lucide-react'
import {
  MAX_PARTIAL_WINDOWS,
  policyFromDraft,
  type RefundCutoffChoice,
  type RefundPolicyDraft,
  type RefundUnit,
} from '@/lib/tickets/refundPolicy'
import { validateCapacityTotal } from '@/lib/events/capacityTotal'

const FIELD =
  'min-h-11 rounded bg-surface px-3 text-body text-fg [color-scheme:dark] outline-none transition-colors focus:bg-surface-raised focus:ring-2 focus:ring-brand-400/50'

type Props = {
  showPolicy: boolean
  draft: RefundPolicyDraft
  onDraftChange: (d: RefundPolicyDraft) => void
  capacity: string
  onCapacityChange: (v: string) => void
  ticketsSold: number
}

export default function RefundCapacityFields({ showPolicy, draft, onDraftChange, capacity, onCapacityChange, ticketsSold }: Props) {
  const { t } = useTranslation('common')
  const k = (key: string, defaultValue: string, vars?: Record<string, unknown>) =>
    t(`composer.refunds.${key}`, { defaultValue, ...(vars || {}) })
  const policy = policyFromDraft(draft)
  const cap = validateCapacityTotal(capacity, ticketsSold)

  const choices: Array<[RefundCutoffChoice, string]> = [
    ['24', k('h24', '24 hours before')],
    ['48', k('h48', '48 hours before')],
    ['168', k('d7', '7 days before')],
    ['custom', k('custom', 'Custom')],
    ['none', k('none', 'No refunds')],
  ]
  const unitSelect = (value: RefundUnit, onChange: (u: RefundUnit) => void, label: string) => (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value as RefundUnit)} className={FIELD}>
      <option value="hours">{k('hours', 'hours')}</option>
      <option value="days">{k('days', 'days')}</option>
    </select>
  )
  const setPartial = (i: number, patch: Partial<RefundPolicyDraft['partial'][number]>) =>
    onDraftChange({ ...draft, partial: draft.partial.map((w, j) => (j === i ? { ...w, ...patch } : w)) })

  return (
    <div className="mt-3 space-y-3">
      {showPolicy && (
        <div className="rounded bg-surface-low p-4">
          <p className="text-body text-fg-soft">{k('title', 'Refund policy')}</p>
          <p className="mt-1 text-xs text-fg-subtle">
            {k('hint', 'Shown on your event page, at checkout and on every ticket. A change applies to tickets sold after you save.')}
          </p>

          <fieldset className="mt-3">
            <legend className="text-xs font-medium text-fg-muted">{k('cutoff', 'Full refund until')}</legend>
            <div className="mt-2 flex flex-wrap gap-2" role="radiogroup">
              {choices.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={draft.choice === value}
                  onClick={() =>
                    onDraftChange({
                      ...draft,
                      choice: value,
                      partial: value === 'none' ? [] : draft.partial,
                      customAmount: value === 'custom' && !draft.customAmount ? '3' : draft.customAmount,
                    })
                  }
                  className={`min-h-11 rounded px-4 text-sm font-medium transition-colors ${
                    draft.choice === value ? 'bg-inverse text-on-inverse' : 'bg-surface text-fg-muted hover:bg-surface-high hover:text-fg'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          {draft.choice === 'custom' && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <input
                inputMode="numeric"
                aria-label={k('customAmount', 'Full refund until how long before the start')}
                value={draft.customAmount}
                onChange={(e) => onDraftChange({ ...draft, customAmount: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })}
                className={`${FIELD} w-20`}
              />
              {unitSelect(draft.customUnit, (u) => onDraftChange({ ...draft, customUnit: u }), k('unit', 'Unit'))}
              <span className="text-sm text-fg-muted">{k('before', 'before the start')}</span>
            </div>
          )}

          {draft.choice !== 'none' &&
            draft.partial.map((w, i) => (
              <div key={i} className="mt-3 flex flex-wrap items-center gap-2">
                <span className="text-sm text-fg-muted">{k('then', 'Then')}</span>
                <input
                  inputMode="numeric"
                  aria-label={k('percent', 'Refund percentage')}
                  value={w.percent}
                  onChange={(e) => setPartial(i, { percent: e.target.value.replace(/[^0-9]/g, '').slice(0, 2) })}
                  className={`${FIELD} w-16`}
                />
                <span className="text-sm text-fg-muted">{k('percentUntil', '% back until')}</span>
                <input
                  inputMode="numeric"
                  aria-label={k('windowAmount', 'Until how long before the start')}
                  value={w.amount}
                  onChange={(e) => setPartial(i, { amount: e.target.value.replace(/[^0-9]/g, '').slice(0, 4) })}
                  className={`${FIELD} w-20`}
                />
                {unitSelect(w.unit, (u) => setPartial(i, { unit: u }), k('unit', 'Unit'))}
                <span className="text-sm text-fg-muted">{k('before', 'before the start')}</span>
                <button
                  type="button"
                  aria-label={k('remove', 'Remove')}
                  onClick={() => onDraftChange({ ...draft, partial: draft.partial.filter((_, j) => j !== i) })}
                  className="flex h-11 w-11 items-center justify-center rounded text-fg-subtle hover:bg-surface-high hover:text-fg"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            ))}

          {draft.choice !== 'none' && draft.partial.length < MAX_PARTIAL_WINDOWS && (
            <button
              type="button"
              onClick={() =>
                onDraftChange({
                  ...draft,
                  partial: [...draft.partial, { amount: draft.partial.length === 0 ? '24' : '2', unit: 'hours', percent: draft.partial.length === 0 ? '50' : '25' }],
                })
              }
              className="mt-3 inline-flex min-h-11 items-center gap-2 rounded bg-surface px-4 text-sm font-medium text-fg-muted hover:bg-surface-high hover:text-fg"
            >
              <Plus className="h-4 w-4" aria-hidden="true" /> {k('addPartial', 'Add a partial refund')}
            </button>
          )}

          {!policy.ok && (
            <p role="alert" className="mt-3 text-xs font-medium text-danger-soft">
              {policy.error === 'percent'
                ? k('errors.percent', 'Enter a percentage from 1 to 99.')
                : policy.error === 'order'
                  ? k('errors.order', 'Each partial refund must end closer to the start and refund less than the one before.')
                  : k('errors.hours', 'Enter a whole number of hours or days, up to one year.')}
            </p>
          )}
          <p className="mt-3 text-xs text-fg-subtle">
            {k(
              'feeNote',
              'Attendees who cancel in time get the ticket price back less the card processing fee; the service fee is not refunded. If you cancel the event, everyone gets a full refund.'
            )}
          </p>
        </div>
      )}

      <div className="rounded bg-surface-low p-4">
        <label htmlFor="capacity-total" className="text-body text-fg-soft">
          {t('composer.capacityTotal.label', { defaultValue: 'Event capacity (all ticket types)' })}
        </label>
        <p className="mt-1 text-xs text-fg-subtle">
          {t('composer.capacityTotal.hint', {
            defaultValue: 'Optional. The event sells out once this many tickets are sold, whatever the mix of ticket types.',
          })}
        </p>
        <input
          id="capacity-total"
          inputMode="numeric"
          placeholder={t('composer.capacityTotal.placeholder', { defaultValue: 'No limit' })}
          value={capacity}
          onChange={(e) => onCapacityChange(e.target.value.replace(/[^0-9]/g, '').slice(0, 7))}
          className={`${FIELD} mt-2 w-40`}
          aria-invalid={!cap.ok}
        />
        {!cap.ok && (
          <p role="alert" className="mt-2 text-xs font-medium text-danger-soft">
            {cap.error === 'below_sold'
              ? t('composer.capacityTotal.errors.below_sold', {
                  defaultValue: '{{min}} tickets are already sold: the capacity cannot be lower.',
                  min: cap.min,
                })
              : cap.error === 'too_big'
                ? t('composer.capacityTotal.errors.too_big', { defaultValue: 'Enter at most 1,000,000.' })
                : t('composer.capacityTotal.errors.not_whole', { defaultValue: 'Enter a whole number.' })}
          </p>
        )}
      </div>
    </div>
  )
}
