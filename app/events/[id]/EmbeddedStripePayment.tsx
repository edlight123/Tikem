'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { loadStripe } from '@stripe/stripe-js'
import { Elements, PaymentElement, useStripe, useElements } from '@stripe/react-stripe-js'
import { useRouter } from 'next/navigation'
import { X, CreditCard, Lock } from 'lucide-react'
import { useToast } from '@/components/ui/Toast'
import { useTranslation } from 'react-i18next'
import { priceOrder } from '@/lib/checkout/buyer-pricing'
import { addOnErrorMessage } from '@/components/AddOnsPicker'
import type { Attribution } from '@/lib/attribution'

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!)

/** The seats the server holds for this checkout (lib/tickets/seatHolds.ts). */
interface SeatHold {
  id: string
  expiresAt: string
  releaseToken: string
}

/** "Seats held for 7:42", ticking down; the expiry note once the hold runs out. */
function SeatHoldCountdown({ expiresAt, t }: { expiresAt: string; t: (key: string, opts?: any) => string }) {
  const end = new Date(expiresAt).getTime()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (!Number.isFinite(end)) return null
  const left = Math.max(0, Math.floor((end - now) / 1000))
  if (left <= 0) {
    return <p className="mb-4 text-center text-xs text-fg-muted">{t('checkout.seat_hold_expired')}</p>
  }
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
  return (
    <p className="mb-4 text-center text-xs text-fg-muted" aria-live="off">
      {t('checkout.seats_held_for', { time })}
    </p>
  )
}

/**
 * The breakdown the SERVER computed for this PaymentIntent.
 *
 * Preferred over anything this component could work out: it is the same object the
 * charge amount was built from, so the "Pay X" button cannot drift from what the
 * card is actually charged — including buyer-pays markets, where the fee is added
 * on top of the face value.
 */
interface ServerPricing {
  currency: string
  incidence: 'organizer' | 'buyer'
  faceValue: number
  buyerFee: number
  total: number
  /**
   * A Haiti event priced in HTG and charged in USD: the HTG figures the buyer was
   * quoted, and the rate (HTG per USD) the card charge was converted at.
   */
  local?: { currency: string; faceValue: number; buyerFee: number; total: number; ratePerUsd: number }
}

interface CheckoutFormProps {
  eventId: string
  eventTitle: string
  quantity: number
  /** Face-value total, used only until the server's breakdown arrives. */
  totalAmount: number
  currency: string
  country?: string
  /** The organizer's absorb/pass-on choice for this event, when they made one. */
  feeIncidence?: string | null
  /** PAID tickets in the order (the market's fixed fee is per paid ticket). */
  paidQuantity: number
  pricing: ServerPricing | null
  onClose: () => void
  clientSecret: string
  /**
   * Where a GUEST goes once the card clears — their own signed ticket page. Account
   * holders have /tickets and this stays null for them.
   */
  guestTicketUrl: string | null
  /**
   * Tells the sheet when a payment is being confirmed or has gone through, so
   * closing it then never releases the seat hold the payment is about to convert.
   */
  onPaymentStateChange: (state: 'idle' | 'confirming' | 'paid') => void
  t: any
}

function CheckoutForm({ eventId, eventTitle, quantity, totalAmount, currency, country, feeIncidence, paidQuantity, pricing, onClose, clientSecret, guestTicketUrl, onPaymentStateChange, t }: CheckoutFormProps) {
  // Server breakdown when we have it; the same shared calculation as a fallback so a
  // buyer-pays market never renders a bare face value as the total. Priced against
  // the EVENT, so an organizer who absorbs the fee is not shown one.
  const local = priceOrder(
    totalAmount,
    { country, currency, fee_incidence: feeIncidence },
    { quantity: paidQuantity, currency }
  )
  // A converted order (HTG event, USD card) is summarised in the currency the
  // buyer was quoted; the USD charge is stated once, under the total.
  const converted = pricing?.local || null
  const faceValue = converted ? converted.faceValue : pricing ? pricing.faceValue : local.faceValue
  const buyerFee = converted ? converted.buyerFee : pricing ? pricing.buyerFee : local.buyerFee
  const chargeTotal = pricing ? pricing.total : local.total
  const shownTotal = converted ? converted.total : chargeTotal
  const chargeCurrency = pricing?.currency || currency
  const shownCurrency = converted ? converted.currency : chargeCurrency
  const showFeeLine = buyerFee > 0
  const formatAmount = (amount: number) => `${amount.toLocaleString()} ${shownCurrency}`

  const stripe = useStripe()
  const elements = useElements()
  const router = useRouter()
  const { showToast } = useToast()
  const [error, setError] = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!stripe || !elements) {
      return
    }

    setProcessing(true)
    setError(null)
    onPaymentStateChange('confirming')

    try {
      const { error: submitError } = await stripe.confirmPayment({
        elements,
        confirmParams: {
          return_url: `${window.location.origin}/purchase/success`,
        },
        redirect: 'if_required',
      })

      if (submitError) {
        setError(
          submitError.message || t('checkout.payment_failed', { defaultValue: 'Payment failed' })
        )
        setProcessing(false)
        onPaymentStateChange('idle')
      } else {
        // From here the card has been charged: the hold must convert, never be released.
        onPaymentStateChange('paid')
        // Payment succeeded - create tickets immediately
        try {
          // Get the payment intent ID from the elements
          const { paymentIntent } = await stripe.retrievePaymentIntent(clientSecret)
          
          if (paymentIntent) {
            // Call our API to create tickets
            const response = await fetch('/api/tickets/create-from-payment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              // The client secret proves this browser paid; a guest has no session.
              body: JSON.stringify({ paymentIntentId: paymentIntent.id, clientSecret }),
            })

            if (response.status === 409) {
              // Refunded automatically (sold out while paying, or the order could not be filled). Never say "successful".
              // Sold out, or another automatic refund (an order that could not be filled).
              const data = await response.json().catch(() => ({}))
              const soldOut = data?.code !== 'order_refunded'
              showToast({
                type: 'error',
                title: t(soldOut ? 'checkout.sold_out_refund_title' : 'checkout.order_refund_title'),
                message: t(soldOut ? 'checkout.sold_out_refund_message' : 'checkout.order_refund_message'),
                duration: 9000,
              })
              router.push(`/events/${eventId}`)
              router.refresh()
              return
            }
            if (!response.ok) {
              console.error('Failed to create tickets immediately, webhook will handle it')
            }
          }
        } catch (err) {
          console.error('Error creating tickets:', err)
          // Don't fail the whole flow - webhook will handle it
        }

        // Show success message
        showToast({
          type: 'success',
          title: t('checkout.payment_successful_title', { defaultValue: 'Payment successful!' }),
          message:
            quantity > 1
              ? t('checkout.payment_successful_message_plural', {
                  defaultValue: 'Your tickets have been confirmed',
                })
              : t('checkout.payment_successful_message', {
                  defaultValue: 'Your ticket has been confirmed',
                }),
          duration: 5000
        })

        // Where to land. A guest has no /tickets page — send them to their signed
        // ticket link, which is also where the account is offered.
        if (guestTicketUrl) {
          window.location.href = `${guestTicketUrl}?purchased=1`
          return
        }

        router.push(`/tickets?payment_success=true`)
        router.refresh()
      }
    } catch (err: any) {
      setError(
        err.message || t('checkout.unexpected_error', { defaultValue: 'An unexpected error occurred' })
      )
      setProcessing(false)
      // The outcome is unknown (the charge may have gone through): keep the hold
      // rather than release a seat that may be paid for. It expires on its own.
      onPaymentStateChange('confirming')
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Order Summary */}
      <div className="bg-surface rounded-2xl p-4">
        <h3 className="mb-3 font-display lowercase italic !text-title !leading-snug text-fg">{t('events.order_summary')}</h3>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between">
            <span className="text-fg-muted">{eventTitle}</span>
            <span className="font-medium text-fg">x{quantity}</span>
          </div>
          {showFeeLine && (
            <>
              <div className="flex justify-between">
                <span className="text-fg-muted">{t('events.subtotal', { defaultValue: 'Subtotal' })}</span>
                <span className="font-medium text-fg">{formatAmount(faceValue)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-fg-muted">
                  {t('checkout.service_fee', { defaultValue: 'Service fee' })}
                </span>
                <span className="font-medium text-fg">{formatAmount(buyerFee)}</span>
              </div>
            </>
          )}
          <div className="flex justify-between items-center pt-2 border-t border-line">
            <span className="font-semibold text-fg">{t('events.total')}</span>
            <span className="text-lg font-bold text-fg">{formatAmount(shownTotal)}</span>
          </div>
          {converted && (
            <p className="text-xs text-fg-muted">
              {t('checkout.card_charged_usd', {
                amount: chargeTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
                rate: converted.ratePerUsd.toLocaleString(undefined, { maximumFractionDigits: 2 }),
                defaultValue: 'Your card is charged {{amount}} USD, at {{rate}} HTG per dollar.',
              })}
            </p>
          )}
          {showFeeLine && (
            <p className="text-xs text-fg-subtle">
              {t('checkout.service_fee_nonrefundable', {
                defaultValue: 'Service fee is non-refundable unless the event is cancelled.',
              })}
            </p>
          )}
        </div>
      </div>

      {/* Payment Element */}
      <div className="bg-surface rounded-2xl p-4">
        <div className="flex items-center gap-2 mb-4">
          <CreditCard className="w-5 h-5 text-fg-muted" />
          <h3 className="font-display lowercase italic !text-title !leading-snug text-fg">{t('events.payment_details')}</h3>
        </div>
        <PaymentElement />
      </div>

      {error && (
        <div className="rounded-xl bg-danger-strong/10 p-4">
          <p className="text-sm text-danger-soft">{error}</p>
        </div>
      )}

      {/* Security Badge */}
      <div className="flex items-center justify-center gap-2 text-xs text-fg-muted">
        <Lock className="w-3 h-3" />
        <span>{t('events.secure_payment_stripe')}</span>
      </div>

      {/* Action Buttons */}
      <div className="flex gap-3">
        <button
          type="button"
          onClick={onClose}
          disabled={processing}
          className="flex-1 h-12 px-4 rounded bg-surface-raised font-medium text-fg hover:bg-surface-high disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {t('common.cancel')}
        </button>
        <button
          type="submit"
          disabled={!stripe || processing}
          className="flex-1 h-12 px-4 rounded bg-inverse text-on-inverse font-semibold hover:bg-inverse-hover disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {processing ? t('events.processing') : `${t('events.pay')} ${chargeTotal.toLocaleString()} ${chargeCurrency}`}
        </button>
      </div>
    </form>
  )
}

interface EmbeddedStripePaymentProps {
  eventId: string
  eventTitle: string
  userId: string | null
  quantity: number
  /**
   * PAID tickets in the order, for the pre-server fallback total. Defaults to
   * `quantity`; a mixed cart's free tickets must not be counted.
   */
  paidQuantity?: number
  /** FACE total, after any promo. The fee (buyer-pays) is added on top by the server. */
  totalAmount: number
  currency: string
  /** Event country — the default for who pays the fee. */
  country?: string
  /** The organizer's own absorb/pass-on choice, which outranks the country default. */
  feeIncidence?: string | null
  tierId?: string
  /**
   * The whole cart, one entry per tier. Sent as `tiers` so a mixed cart (VIP ×1 +
   * GA ×2) is priced and issued per tier; `tierId` + `quantity` remain for a
   * single-tier purchase.
   */
  tiers?: { tierId: string; quantity: number }[]
  /** Add-ons picked after the tickets (lib/addons/addOns.ts); the server prices them. */
  addOns?: { id: string; option: string | null; quantity: number }[]
  promoCodeId?: string
  /** Promoter ref code captured from `?ref=` — resolved and attributed server-side. */
  refCode?: string
  /** Tracking-link / utm attribution captured on the event page. */
  attribution?: Attribution | null
  /**
   * A GUEST's access code for a password-protected event. There is no uid to hold a
   * grant before the order exists, so the code is presented with the PaymentIntent
   * request and re-verified server-side. Null for account holders, who are admitted
   * by their stored grant.
   */
  accessCode?: string | null
  /**
   * Present when the buyer has no account: the contact details they gave at checkout.
   * Forwarded to create-payment-intent, which validates them and mints the guest order
   * BEFORE the card is charged, so the confirmation recipient is fixed by then.
   */
  guest?: { name: string; email: string; phone: string } | null
  /**
   * Answers to the organizer's registration questions (lib/registration-questions),
   * collected before this sheet opened. The server validates and stores them.
   */
  registrationAnswers?: { order?: Record<string, unknown>; attendees?: Array<Record<string, unknown>> } | null
  /** A name per ticket (lib/tickets/holder-names), staged by create-payment-intent. */
  holderNames?: Array<{ tierId: string; name: string }> | null
  onClose: () => void
}

export default function EmbeddedStripePayment({
  eventId,
  eventTitle,
  userId,
  quantity,
  paidQuantity,
  totalAmount,
  currency,
  country,
  feeIncidence,
  tierId,
  tiers,
  addOns,
  promoCodeId,
  refCode,
  attribution,
  accessCode,
  guest,
  registrationAnswers,
  holderNames,
  onClose
}: EmbeddedStripePaymentProps) {
  // Stable dependency for the PaymentIntent effect (an object would re-fire it).
  const attributionKey = attribution ? JSON.stringify(attribution) : ''
  const addOnsKey =
    addOns && addOns.length > 0 ? JSON.stringify(addOns.map((a) => ({ id: a.id, option: a.option, quantity: a.quantity }))) : ''
  const registrationAnswersKey = registrationAnswers ? JSON.stringify(registrationAnswers) : ''
  const holderNamesKey = holderNames && holderNames.length > 0 ? JSON.stringify(holderNames) : ''
  const tiersKey = tiers && tiers.length > 0 ? JSON.stringify(tiers.map((l) => ({ tierId: l.tierId, quantity: l.quantity }))) : ''
  const { t, i18n } = useTranslation('common')
  const [clientSecret, setClientSecret] = useState<string | null>(null)
  const [pricing, setPricing] = useState<ServerPricing | null>(null)
  const [guestTicketUrl, setGuestTicketUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [seatHold, setSeatHold] = useState<SeatHold | null>(null)
  const seatHoldRef = useRef<SeatHold | null>(null)
  // 'confirming' / 'paid': a payment is in flight or done, so the hold is the
  // buyer's seat and must never be released by closing the sheet.
  const paymentStateRef = useRef<'idle' | 'confirming' | 'paid'>('idle')
  const onPaymentStateChange = useCallback((state: 'idle' | 'confirming' | 'paid') => {
    // Once paid, always paid.
    if (paymentStateRef.current !== 'paid') paymentStateRef.current = state
  }, [])
  const closeButtonRef = useRef<HTMLButtonElement>(null)

  // Closing the sheet without paying gives the held seats back now instead of at
  // expiry. Never while a payment is confirming or after it succeeded: the order
  // (create-from-payment / the webhook) is about to convert that very hold.
  const closeSheet = useCallback(() => {
    const hold = seatHoldRef.current
    seatHoldRef.current = null
    if (hold && paymentStateRef.current === 'idle') {
      fetch('/api/checkout/release-hold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ holdId: hold.id, releaseToken: hold.releaseToken }),
        keepalive: true,
      }).catch(() => undefined)
    }
    onClose()
  }, [onClose])

  // Modal a11y: close on Escape, focus the first control on mount.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeSheet()
    }
    document.addEventListener('keydown', onKeyDown)
    closeButtonRef.current?.focus()
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [closeSheet])

  // Map i18next language codes to Stripe locale codes
  const getStripeLocale = () => {
    const lang = i18n.language
    if (lang === 'fr') return 'fr'
    if (lang === 'ht') return 'fr' // Stripe doesn't support Haitian Creole, use French as fallback
    return 'en' // Default to English
  }

  useEffect(() => {
    // Create PaymentIntent on component mount
    const createPaymentIntent = async () => {
      try {
        const response = await fetch('/api/create-payment-intent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId,
            quantity,
            // The cart, per tier, when there is one; the server prices every line.
            ...(tiersKey ? { tiers: JSON.parse(tiersKey) } : { tierId }),
            ...(addOnsKey ? { addOns: JSON.parse(addOnsKey) } : {}),
            promoCodeId,
            ...(refCode ? { refCode } : {}),
            ...(attributionKey ? { attribution: JSON.parse(attributionKey) } : {}),
            ...(guest ? { guest } : {}),
            ...(accessCode ? { accessCode } : {}),
            ...(registrationAnswersKey ? { registrationAnswers: JSON.parse(registrationAnswersKey) } : {}),
            ...(holderNamesKey ? { holderNames: JSON.parse(holderNamesKey) } : {}),
          }),
        })

        const data = await response.json()

        if (!response.ok) {
          const addOnMessage = addOnErrorMessage(data?.code, t)
          if (addOnMessage) throw new Error(addOnMessage)
          // Haiti card refusals: below the card minimum, or no trustworthy rate.
          if (data?.code === 'card_amount_below_minimum' && Number(data?.minimumHtg) > 0) {
            throw new Error(
              t('checkout.card_below_minimum', {
                amount: Number(data.minimumHtg).toLocaleString(),
                defaultValue: data.error,
              })
            )
          }
          if (data?.code === 'card_fx_unavailable') {
            throw new Error(t('checkout.card_fx_unavailable', { defaultValue: data.error }))
          }
          if (data?.code === 'registration_answers_invalid') {
            throw new Error(
              t('registrationQuestions.serverInvalid', {
                ns: 'events',
                defaultValue: 'Please check your answers to the registration questions.',
              })
            )
          }
          if (data?.code === 'organizer_payments_unavailable') {
            throw new Error(
              t('checkout.organizer_payments_unavailable', { defaultValue: data.error })
            )
          }
          throw new Error(
            data.error || t('checkout.initialize_payment_failed', { defaultValue: 'Failed to initialize payment' })
          )
        }

        setClientSecret(data.clientSecret)
        setPricing(data.pricing || null)
        setGuestTicketUrl(data.guestTicketUrl || null)
        if (data.seatHold?.id) {
          seatHoldRef.current = data.seatHold
          setSeatHold(data.seatHold)
        }
      } catch (err: any) {
        setError(
          err.message ||
            t('checkout.initialize_payment_failed', { defaultValue: 'Failed to initialize payment' })
        )
      } finally {
        setLoading(false)
      }
    }

    createPaymentIntent()
    // `guest` is a fresh object each render; key the effect on its VALUES so a guest
    // checkout doesn't re-mint a PaymentIntent (and a second guest order) on every
    // parent re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, quantity, tierId, tiersKey, addOnsKey, promoCodeId, refCode, attributionKey, accessCode, guest?.name, guest?.email, guest?.phone, registrationAnswersKey, holderNamesKey])

  const appearance = {
    theme: 'night' as const,
    variables: {
      colorPrimary: '#14B8A6',
      colorBackground: '#0a0a0a',
      colorText: '#ffffff',
      colorDanger: '#ef4444',
      fontFamily: 'system-ui, sans-serif',
      spacingUnit: '4px',
      borderRadius: '4px',
    },
  }

  return (
    <div className="fixed inset-0 bg-scrim-light z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('events.complete_payment')}
        className="bg-surface-raised-solid w-full sm:max-w-lg sm:rounded-2xl rounded-t-2xl max-h-[90vh] overflow-y-auto"
      >
        {/* Header */}
        <div className="sticky top-0 z-10 bg-surface-raised-solid px-6 py-4 flex items-center justify-between">
          <h2 className="font-display lowercase italic !text-section !leading-snug text-fg">{t('events.complete_payment')}</h2>
          <button
            ref={closeButtonRef}
            onClick={closeSheet}
            className="p-2 hover:bg-surface-raised rounded transition-colors"
            aria-label={t('common.close')}
          >
            <X className="w-5 h-5 text-fg-subtle" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6">
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-brand-500"></div>
            </div>
          ) : error ? (
            <div className="rounded-lg bg-danger-strong/10 p-6 text-center">
              <p className="text-danger-soft mb-4">{error}</p>
              <button
                onClick={closeSheet}
                className="px-6 py-2 bg-danger-strong text-fg rounded-lg hover:bg-danger-strong"
              >
                {t('common.close')}
              </button>
            </div>
          ) : clientSecret ? (
            <>
              {seatHold && <SeatHoldCountdown expiresAt={seatHold.expiresAt} t={t} />}
              <Elements stripe={stripePromise} options={{ clientSecret, appearance, locale: getStripeLocale() as any }}>
                <CheckoutForm
                  eventId={eventId}
                  eventTitle={eventTitle}
                  quantity={quantity}
                  totalAmount={totalAmount}
                  currency={currency}
                  country={country}
                  feeIncidence={feeIncidence}
                  paidQuantity={paidQuantity ?? quantity}
                  pricing={pricing}
                  onClose={closeSheet}
                  clientSecret={clientSecret}
                  guestTicketUrl={guestTicketUrl}
                  onPaymentStateChange={onPaymentStateChange}
                  t={t}
                />
              </Elements>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
