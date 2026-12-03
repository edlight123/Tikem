'use client'

/**
 * "Cancel ticket" on the web ticket page (lib/tickets/selfCancel.ts). Shows the
 * policy the ticket was sold under, then a confirmation with the exact refund
 * (GET /api/tickets/{id}/cancel). When the policy gives nothing back the holder
 * can still cancel (their spot goes to someone else), but only after ticking
 * an explicit "no refund" box. POST sends the confirmed amount; a deadline that
 * passed meanwhile comes back as a new quote to confirm again.
 */
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslation } from 'react-i18next'
import RefundPolicyNote from '@/components/events/RefundPolicyNote'

type Quote =
  | { ok: true; kind: 'free'; eventStartsAt: string | null }
  | {
      ok: true
      kind: 'paid'
      percent: number
      amount: number
      currency: string
      noRefund: boolean
      policy: unknown
      eventStartsAt: string | null
      timezone: string | null
    }
  | { ok: false; code: string }

function formatMoneyForLang(amount: number, currency: string, lang: string): string {
  try {
    return new Intl.NumberFormat(lang, { style: 'currency', currency }).format(amount)
  } catch {
    return `${amount.toFixed(2)} ${currency}`
  }
}

const PRIMARY_BTN = 'rounded-lg bg-red-500/90 font-bold text-white transition-colors hover:bg-red-500 disabled:opacity-50'

export default function CancelTicketAction({ ticketId, timeZone, guestToken }: { ticketId: string; timeZone?: string | null; /** A guest's signed order token: cancels without an account. */ guestToken?: string }) {
  const { t, i18n } = useTranslation('tickets')
  const router = useRouter()
  const [quote, setQuote] = useState<Quote | null>(null)
  const [open, setOpen] = useState(false)
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const k = (key: string, defaultValue: string, vars?: Record<string, unknown>) =>
    t(`selfCancel.${key}`, { defaultValue, ...(vars || {}) }) as string
  const money = (amount: number, currency: string) => formatMoneyForLang(amount, currency, i18n.language || 'en')

  useEffect(() => {
    let live = true
    fetch(`/api/tickets/${encodeURIComponent(ticketId)}/cancel${guestToken ? `?guestToken=${encodeURIComponent(guestToken)}` : ''}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((q) => live && setQuote(q))
      .catch(() => live && setQuote(null))
    return () => {
      live = false
    }
  }, [ticketId])

  if (done) {
    return (
      <p role="status" className="rounded-xl bg-white/[0.055] px-4 py-3 text-sm text-white/80">
        {done}
      </p>
    )
  }
  if (!quote || !quote.ok) return null

  const paid = quote.kind === 'paid' ? quote : null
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
        setDone(
          body.outcome === 'review'
            ? k('doneReview', 'Your ticket was cancelled. Tikèm is reviewing your refund of {{amount}} and will email you.', {
                amount: money(amount, body.currency),
              })
            : amount > 0
              ? k('doneRefund', 'Your ticket was cancelled. {{amount}} is on its way back to your original payment method.', {
                  amount: money(amount, body.currency),
                })
              : k('done', 'Your ticket was cancelled.')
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
          className="text-xs text-white/60"
        />
      )}
      {!open ? (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="block w-full rounded-xl bg-white/[0.055] px-4 py-3 text-center text-sm font-semibold text-white/80 transition-colors hover:bg-white/[0.1]"
        >
          {k('button', 'Cancel ticket')}
        </button>
      ) : (
        <div role="dialog" aria-modal="false" aria-labelledby="cancel-ticket-title" className="rounded-xl bg-white/[0.055] p-4">
          <h3 id="cancel-ticket-title" className="text-base font-bold text-white">
            {k('title', 'Cancel this ticket?')}
          </h3>
          {!paid ? (
            <p className="mt-2 text-sm text-white/70">{k('free', 'Your spot will be released for someone else.')}</p>
          ) : paid.noRefund ? (
            <p className="mt-2 text-sm text-white/70">
              {k('noRefund', "You won't get a refund: the refund deadline has passed or this event has no refunds. Your ticket will be cancelled and your spot given to someone else.")}
            </p>
          ) : (
            <>
              <p className="mt-2 text-lg font-bold text-white">
                {k('refundAmount', "You'll get {{amount}} back", { amount: money(paid.amount, paid.currency) })}
              </p>
              <p className="mt-1 text-xs text-white/60">
                {paid.percent >= 100
                  ? k('priceNote', "(the ticket price; Tikèm's service fee isn't refunded)")
                  : k('pricePartNote', "({{percent}}% of the ticket price; Tikèm's service fee isn't refunded)", {
                      percent: paid.percent,
                    })}
              </p>
            </>
          )}
          {needsAck && (
            <label className="mt-3 flex min-h-11 items-center gap-3 text-sm text-white/80">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="h-5 w-5" />
              {k('confirmNoRefund', "I understand I won't get a refund")}
            </label>
          )}
          {message && (
            <p role="alert" className="mt-3 text-xs font-semibold text-amber-300">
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
              className="min-h-11 flex-1 rounded-lg bg-white/[0.08] text-sm font-semibold text-white/80 hover:bg-white/[0.14]"
            >
              {k('keep', 'Keep ticket')}
            </button>
            <button
              type="button"
              disabled={busy || (needsAck && !ack)}
              onClick={confirm}
              className={`min-h-11 flex-1 text-sm ${PRIMARY_BTN}`}
            >
              {paid && !paid.noRefund
                ? k('confirmRefund', 'Cancel and refund {{amount}}', { amount: money(paid.amount, paid.currency) })
                : k('confirm', 'Cancel ticket')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
