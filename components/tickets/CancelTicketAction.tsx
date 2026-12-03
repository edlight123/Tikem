'use client'

/**
 * "Cancel ticket" on the web ticket page (lib/tickets/selfCancel.ts). Shows the
 * policy the ticket was sold under, then a confirmation with the exact refund
 * (GET /api/tickets/{id}/cancel). When the policy gives nothing back the holder
 * can still cancel (their spot goes to someone else), but only after ticking
 * an explicit "no refund" box. POST sends the confirmed amount; a deadline that
 * passed meanwhile comes back as a new quote to confirm again.
 *
 * Honest per rail: a card refund goes back automatically; a MonCash / NatCash /
 * SogePay refund ('manual') is sent by hand by the Tikèm team, and says so.
 */
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslation } from 'react-i18next'
import RefundPolicyNote from '@/components/events/RefundPolicyNote'
import { formatMoney } from '@/lib/money'

type Quote =
  | { ok: true; kind: 'free'; eventStartsAt: string | null }
  | {
      ok: true
      kind: 'paid'
      percent: number
      amount: number
      currency: string
      rail?: 'card' | 'manual'
      noRefund: boolean
      policy: unknown
      eventStartsAt: string | null
      timezone: string | null
    }
  | { ok: false; code: string }

export default function CancelTicketAction({
  ticketId,
  timeZone,
  guestToken,
}: {
  ticketId: string
  timeZone?: string | null
  /** A guest's signed order token: cancels without an account. */
  guestToken?: string
}) {
  const { t } = useTranslation('tickets')
  const router = useRouter()
  const [quote, setQuote] = useState<Quote | null>(null)
  const [open, setOpen] = useState(false)
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const k = (key: string, defaultValue: string, vars?: Record<string, unknown>) =>
    t(`selfCancel.${key}`, { defaultValue, ...(vars || {}) }) as string
  const money = (amount: number, currency: string) => formatMoney(amount, currency)

  useEffect(() => {
    let live = true
    fetch(`/api/tickets/${encodeURIComponent(ticketId)}/cancel${guestToken ? `?guestToken=${encodeURIComponent(guestToken)}` : ''}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((q) => live && setQuote(q))
      .catch(() => live && setQuote(null))
    return () => {
      live = false
    }
  }, [ticketId, guestToken])

  if (done) {
    return (
      <p role="status" className="rounded bg-surface px-4 py-3 text-sm text-fg-soft">
        {done}
      </p>
    )
  }
  if (!quote || !quote.ok) return null

  const paid = quote.kind === 'paid' ? quote : null
  const manual = paid?.rail === 'manual'
  const needsAck = Boolean(paid?.noRefund)

  const confirm = async () => {
    setBusy(true)
    setMessage(null)
    try {
      const res = await fetch(`/api/tickets/${encodeURIComponent(ticketId)}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedAmount: paid ? paid.amount : null, ...(guestToken ? { guestToken } : {}) }),
      })
      const body = await res.json().catch(() => ({}))
      if (res.ok && body.ok) {
        const amount = Number(body.amount) || 0
        const vars = { amount: money(amount, body.currency) }
        setDone(
          body.outcome === 'review'
            ? k('doneReview', 'Ticket cancelled. The Tikèm team is checking your refund of {{amount}} and will email you.', vars)
            : body.outcome === 'queued'
              ? k('doneManual', 'Ticket cancelled. The Tikèm team will send {{amount}} back to the account you paid with, within a few business days.', vars)
              : amount > 0
                ? k('doneRefund', 'Ticket cancelled. {{amount}} is on its way back to your card.', vars)
                : k('done', 'Ticket cancelled.')
        )
        setOpen(false)
        router.refresh()
        return
      }
      if (body.code === 'quote_changed' && body.quote) {
        setQuote(body.quote)
        setAck(false)
        setMessage(k('quoteChanged', 'A refund deadline just passed, so the amount changed. Check it and confirm again.'))
        return
      }
      setMessage(k('failed', "We couldn't cancel your ticket. Please try again."))
    } catch {
      setMessage(k('failed', "We couldn't cancel your ticket. Please try again."))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      {paid && (
        <RefundPolicyNote
          policy={paid.policy}
          startsAt={paid.eventStartsAt}
          timeZone={paid.timezone || timeZone}
          className="text-xs text-fg-subtle"
        />
      )}
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="block h-10 w-full rounded bg-surface px-4 text-center text-sm font-medium text-fg-soft transition-colors hover:bg-surface-high"
        >
          {k('button', 'Cancel ticket')}
        </button>
      ) : (
        <div role="dialog" aria-modal="false" aria-labelledby="cancel-ticket-title" className="rounded bg-surface p-4">
          <h3 id="cancel-ticket-title" className="text-body font-semibold text-fg">
            {k('title', 'Cancel this ticket?')}
          </h3>
          {!paid ? (
            <p className="mt-2 text-sm text-fg-muted">{k('free', 'Your spot goes to someone else.')}</p>
          ) : paid.noRefund ? (
            <p className="mt-2 text-sm text-fg-muted">
              {k('noRefund', 'No refund: the refund deadline has passed or this event has no refunds. Your spot goes to someone else.')}
            </p>
          ) : (
            <>
              <p className="mt-2 text-lead font-semibold text-fg">
                {k('refundAmount', "You'll get {{amount}} back", { amount: money(paid.amount, paid.currency) })}
              </p>
              <p className="mt-1 text-xs text-fg-subtle">
                {paid.percent >= 100
                  ? k('priceNote', "The ticket price. Tikèm's service fee isn't refunded.")
                  : k('pricePartNote', "{{percent}}% of the ticket price. Tikèm's service fee isn't refunded.", { percent: paid.percent })}
                {manual ? ` ${k('manualNote', 'Sent back by hand by the Tikèm team within a few business days.')}` : ''}
              </p>
            </>
          )}
          {needsAck && (
            <label className="mt-3 flex min-h-11 items-center gap-3 text-sm text-fg-soft">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="h-5 w-5 accent-brand-500 [color-scheme:dark]" />
              {k('confirmNoRefund', "I understand I won't get a refund")}
            </label>
          )}
          {message && (
            <p role="alert" className="mt-3 text-xs font-medium text-warning">
              {message}
            </p>
          )}
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                setMessage(null)
              }}
              className="h-10 flex-1 rounded bg-surface-raised text-sm font-medium text-fg-soft hover:bg-surface-high"
            >
              {k('keep', 'Keep ticket')}
            </button>
            <button
              type="button"
              disabled={busy || (needsAck && !ack)}
              onClick={confirm}
              className="h-10 flex-1 rounded bg-inverse text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
            >
              {k('confirm', 'Cancel ticket')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
