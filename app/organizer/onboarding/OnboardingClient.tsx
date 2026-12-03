'use client'

import { useTranslation } from 'react-i18next'

import { useMemo, useState } from 'react'
import { loadConnectAndInitialize } from '@stripe/connect-js'
import {
  ConnectAccountOnboarding,
  ConnectComponentsProvider,
} from '@stripe/react-connect-js'
import { BadgeCheck, Landmark, Lock } from 'lucide-react'
import { color } from '@/lib/design/tokens'
import { TikemWordmark } from '@/components/ui/TikemLogo'

/** Languages Stripe's embedded components speak. Kreyòl has none, so it reads French. */
function stripeLocale(lang: string | undefined): string | undefined {
  const code = (lang || '').slice(0, 2).toLowerCase()
  if (code === 'ht' || code === 'fr') return 'fr'
  if (code === 'en') return 'en'
  return undefined
}

/**
 * The client half of /organizer/onboarding: initializes Connect embedded
 * components and renders account onboarding inside the Tikèm canvas.
 *
 * `bearerToken` is non-null only inside the mobile WebView, whose page request
 * carried the Firebase ID token as a header; on the web the session cookie
 * authenticates the account-session fetches instead.
 */
export default function OnboardingClient({ bearerToken }: { bearerToken: string | null }) {
  const { t, i18n } = useTranslation('organizer')

  const [failed, setFailed] = useState<string | null>(null)

  const connectInstance = useMemo(() => {
    // 'use client' components still render once on the server; connect-js
    // touches the DOM, so initialization must wait for the browser.
    if (typeof window === 'undefined') return null
    const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY
    if (!publishableKey) return null

    return loadConnectAndInitialize({
      publishableKey,
      locale: stripeLocale(i18n.language),
      fetchClientSecret: async () => {
        const res = await fetch('/api/organizer/stripe/account-session', {
          method: 'POST',
          credentials: 'include',
          headers: bearerToken ? { Authorization: `Bearer ${bearerToken}` } : undefined,
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok || !data.clientSecret) {
          setFailed(data?.code === 'no_account' || data?.code === 'reconnect_needed' ? 'no_account' : 'error')
          throw new Error(data?.error || 'Failed to create account session')
        }
        return data.clientSecret
      },
      // Tikèm's canvas, straight from the design tokens: near-black surfaces,
      // teal as the sparing accent, the one 4px radius. Stripe controls
      // the component internals; these variables carry the rest of the way.
      appearance: {
        overlays: 'dialog',
        variables: {
          colorPrimary: color.brand[500],
          colorBackground: color.surface.solid,
          colorText: color.fg.DEFAULT,
          colorSecondaryText: color.fg['muted-solid'],
          colorBorder: color.line.solid,
          colorDanger: color.danger.DEFAULT,
          borderRadius: '4px',
          // Stripe draws inside its own iframe, so our local font files can't
          // reach it: it loads the same family from Google Fonts by URL.
          fontFamily: '"Plus Jakarta Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
          buttonPrimaryColorBackground: color.fg.DEFAULT,
          buttonPrimaryColorText: color.canvas,
        },
      },
      fonts: [{ cssSrc: 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap' }],
    })
    // The language is read once: Stripe's components keep the locale they start with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bearerToken])

  if (!connectInstance) {
    return (
      <div style={wrap}>
        <div style={inner}>
          <p style={muted}>{t('onboarding.payments_not_configured')}</p>
        </div>
      </div>
    )
  }

  const points = [
    { Icon: BadgeCheck, text: t('onboarding.point_verify', 'Confirm who you are and who receives the money') },
    { Icon: Landmark, text: t('onboarding.point_bank', 'Add the bank account your ticket sales are paid into') },
    { Icon: Lock, text: t('onboarding.point_private', 'Stripe keeps your ID and bank details. Tikèm never sees them.') },
  ]

  return (
    <div style={wrap}>
      <div style={inner}>
        <div style={brandRow}>
          <TikemWordmark style={{ fontSize: 30, color: color.fg.DEFAULT }} />
          <span style={brandX} aria-hidden>
            ×
          </span>
          <span style={stripeName}>Stripe</span>
        </div>

        <h1 style={title}>{t('actions.set_up_payouts')}</h1>
        <p style={muted}>
          {t('onboarding.intro', 'A few minutes, once. After this, your ticket sales are paid into your bank.')}
        </p>

        <ul style={list}>
          {points.map(({ Icon, text }) => (
            <li key={text} style={listItem}>
              <Icon size={18} strokeWidth={1.5} color={color.fg['muted-solid']} aria-hidden style={{ flex: '0 0 18px' }} />
              <span>{text}</span>
            </li>
          ))}
        </ul>

        <div style={panel}>
          {failed === 'no_account' ? (
            <p style={errorText}>
              {t('onboarding.no_account', 'Your payout account hasn’t been created yet. Go back and tap “Set up payouts” first.')}
            </p>
          ) : failed ? (
            <p style={errorText}>{t('onboarding.onboarding_failed')}</p>
          ) : (
            <ConnectComponentsProvider connectInstance={connectInstance}>
              <ConnectAccountOnboarding
                onExit={() => {
                  // Same completion URL the hosted flow used: the web payout page
                  // refreshes status from it, and the mobile WebView watches for
                  // `stripe=return` and closes itself.
                  window.location.assign('/organizer/settings/payouts?stripe=return')
                }}
              />
            </ConnectComponentsProvider>
          )}
        </div>

        <p style={footnote}>
          <Lock size={12} strokeWidth={1.5} aria-hidden style={{ flex: '0 0 12px' }} />
          <span>
          {t('onboarding.secured', 'Secured by Stripe, the payments partner Tikèm uses for tickets.')}</span>
        </p>
      </div>
    </div>
  )
}

// Inline styles rather than a stylesheet: this page renders inside the mobile
// WebView too, and must not depend on dashboard layout CSS.
const wrap: React.CSSProperties = {
  minHeight: '100vh',
  background: color.canvas,
  color: color.fg.DEFAULT,
  display: 'flex',
  justifyContent: 'center',
  padding: '28px 16px 56px',
  fontFamily: 'var(--font-sans), -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
}
const inner: React.CSSProperties = { width: '100%', maxWidth: 560 }
const title: React.CSSProperties = {
  fontFamily: 'var(--font-serif-display), "Instrument Serif", Georgia, "Times New Roman", serif',
  fontStyle: 'italic',
  fontWeight: 400,
  fontSize: 28,
  margin: '0 0 6px',
}
const muted: React.CSSProperties = { color: color.fg['muted-solid'], fontSize: 14, lineHeight: 1.5, margin: '0 0 20px' }
const brandRow: React.CSSProperties = { display: 'flex', alignItems: 'baseline', gap: 10, margin: '0 0 20px' }
const brandX: React.CSSProperties = { color: color.fg['muted-solid'], fontSize: 14 }
const stripeName: React.CSSProperties = { color: color.fg.DEFAULT, fontSize: 17, fontWeight: 600, letterSpacing: '-0.01em' }
const list: React.CSSProperties = { listStyle: 'none', padding: 0, margin: '0 0 24px', display: 'grid', gap: 12 }
const listItem: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, fontSize: 14, color: color.fg.DEFAULT, lineHeight: 1.4 }
// A fill, never a hairline box (docs/POSH_DESIGN_BRIEF.md); the one 4px radius.
const panel: React.CSSProperties = { background: color.surface.solid, borderRadius: 4, padding: '20px 16px' }
const errorText: React.CSSProperties = { color: color.danger.DEFAULT, fontSize: 14, margin: 0 }
const footnote: React.CSSProperties = { color: color.fg['muted-solid'], fontSize: 12, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, margin: '16px 0 0' }
