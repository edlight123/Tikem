'use client'

/**
 * "Refunds: full until Dec 11, 11:00 AM PST; none after", in the event's own
 * time zone (lib/tickets/refundPolicy.ts). On the event page, at checkout and
 * on the ticket. Paid tickets only: a free ticket is simply cancelled.
 */
import { useTranslation } from 'react-i18next'
import { describeRefundPolicy, refundPolicySnapshot } from '@/lib/tickets/refundPolicy'

type Props = {
  policy: unknown
  startsAt: string | null | undefined
  timeZone: string | null | undefined
  className?: string
  /** Add the "fees are not refunded when you cancel" sentence. */
  withFeeNote?: boolean
}

export function useRefundPolicyLine(policy: unknown, startsAt: string | null | undefined, timeZone: string | null | undefined) {
  const { t, i18n } = useTranslation('tickets')
  const set = refundPolicySnapshot(policy)
  // No policy set by the organizer: no refunds through Tikèm (ask the organizer).
  if (!set) return t('refundPolicy.unset', { defaultValue: 'Refunds: none through Tikèm. You can ask the organizer.' }) as string
  const startMs = startsAt ? new Date(startsAt).getTime() : NaN
  return describeRefundPolicy(
    set,
    Number.isFinite(startMs) ? startMs : null,
    i18n.language || 'en',
    timeZone,
    (key, vars) => t(key, { ...(vars || {}), defaultValue: DEFAULTS[key] ?? key }) as string
  )
}

const DEFAULTS: Record<string, string> = {
  'refundPolicy.label': 'Refunds',
  'refundPolicy.none': 'No refunds',
  'refundPolicy.fullUntil': 'full until {{date}}',
  'refundPolicy.percentUntil': '{{percent}}% until {{date}}',
  'refundPolicy.noneAfter': 'none after',
}

export default function RefundPolicyNote({ policy, startsAt, timeZone, className, withFeeNote }: Props) {
  const { t } = useTranslation('tickets')
  const line = useRefundPolicyLine(policy, startsAt, timeZone)
  return (
    <p className={className ?? 'text-xs text-fg-subtle'}>
      {line}
      {withFeeNote && refundPolicySnapshot(policy) ? (
        <>
          {/* The policy line has no closing stop of its own: two sentences, not one run-on. */}
          {/[.!?…]$/.test(line.trim()) ? ' ' : '. '}
          {t('refundPolicy.feeNote', {
            defaultValue: "Tikèm's service fee isn't refunded if you cancel.",
          })}
        </>
      ) : null}
    </p>
  )
}
