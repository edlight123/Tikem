'use client'

/**
 * "Request to join" for an approval-list event (docs/specs/approval-lists-and-plus-ones.md).
 * Stitch: sheet 83599c799500480c9d85c6380f67e656, states 3d94ae23570d41ccb95b15d7888e9f86.
 *
 * Replaces the claim button when `requires_approval` is on. A signed-in guest
 * sends a request (named plus-ones + a short note); their state comes back from
 * GET /api/events/[id]/attend-request: pending, approved (tickets issued) or
 * declined. Signed-out visitors are sent to sign in: a request has to land in an
 * account to be approved and notified.
 *
 * Draw mode (docs/specs/draws-and-bonus-entries.md): the same sheet enters a
 * random draw instead. Extra states: in the draw (entries + personal link),
 * picked (confirm before the deadline, or give the spot back), time ran out,
 * not picked, entries closed. A `?draw=CODE` in the URL is the friend's link
 * that brought this visitor; it rides on the entry as `drawRef`.
 */

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import { Minus, Plus } from 'lucide-react'
import BottomSheet from '@/components/ui/BottomSheet'
import { useToast } from '@/components/ui/Toast'
import RequestStatusLabel, { attendErrorKey } from '@/components/attend-requests/RequestStatusLabel'
import { ATTEND_NOTE_MAX, PLUS_ONE_NAME_MAX } from '@/lib/events/approval'
import { DRAW_REF_PARAM, normalizeRefCode } from '@/lib/draws/rules'
import { formatEventDateTime, type ClockEvent } from '@/lib/datetime/eventClock'

type OwnRequest = {
  id: string
  status: 'pending' | 'approved' | 'declined' | 'cancelled' | 'selected' | 'expired' | 'not_selected'
  plus_ones: Array<{ first_name: string; phone: string | null }>
  quantity: number
  entries?: number
  ref_code?: string | null
  confirm_by?: string | null
}

type DrawInfo = {
  open: boolean
  closesAt: string | null
  confirmHours: number
  bonusMax: number
  entrants: number | null
}

/** The friend's code that brought this visitor, kept across the sign-in round trip. */
function drawRefKey(eventId: string) {
  return `tikem:draw-ref:${eventId}`
}

const field =
  'w-full rounded bg-surface px-4 py-3 text-base text-fg placeholder:text-fg-faint focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50 sm:text-body'

export default function RequestToJoin({
  eventId,
  userId,
  isPasswordProtected = false,
  compact = false,
  family = false,
  draw = false,
  eventTitle = '',
  clockEvent = null,
}: {
  eventId: string
  userId: string | null
  isPasswordProtected?: boolean
  /** The phone's sticky buy bar: one row (status left, action right). */
  compact?: boolean
  /** Family registration (lib/events/family): a Child mark replaces the phone. */
  family?: boolean
  /** The list is filled by a random draw (lib/draws). */
  draw?: boolean
  eventTitle?: string
  /** Country / zone / city, so deadlines print on the event's clock. */
  clockEvent?: ClockEvent
}) {
  const { t, i18n } = useTranslation('common')
  const { showToast } = useToast()
  const [loaded, setLoaded] = useState(false)
  const [request, setRequest] = useState<OwnRequest | null>(null)
  const [allowed, setAllowed] = useState(0)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [guests, setGuests] = useState<Array<{ firstName: string; phone: string; child?: boolean }>>([])
  const [note, setNote] = useState('')
  const [needsCode, setNeedsCode] = useState(false)
  const [code, setCode] = useState('')
  const [drawInfo, setDrawInfo] = useState<DrawInfo | null>(null)
  const [drawRef, setDrawRef] = useState<string | null>(null)

  // A friend's link (?draw=CODE): remember it, so it survives signing in.
  useEffect(() => {
    if (!draw || typeof window === 'undefined') return
    try {
      const fromUrl = normalizeRefCode(new URLSearchParams(window.location.search).get(DRAW_REF_PARAM))
      if (fromUrl) window.sessionStorage.setItem(drawRefKey(eventId), fromUrl)
      setDrawRef(fromUrl || normalizeRefCode(window.sessionStorage.getItem(drawRefKey(eventId))))
    } catch {
      /* storage blocked: the link still works if they enter right away */
    }
  }, [draw, eventId])

  const load = useCallback(async () => {
    if (!userId) {
      setLoaded(true)
      return
    }
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/attend-request`, { cache: 'no-store' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        setRequest(data?.request && data.request.status !== 'cancelled' ? data.request : null)
        setAllowed(Math.max(0, Number(data?.allowedPlusOnes) || 0))
        setDrawInfo(data?.draw || null)
      }
    } catch {
      /* the CTA still works; the POST answers with the real state */
    } finally {
      setLoaded(true)
    }
  }, [eventId, userId])

  useEffect(() => {
    load()
  }, [load])

  const backTo = `/events/${eventId}${draw && drawRef ? `?${DRAW_REF_PARAM}=${drawRef}` : ''}`
  const loginHref = `/auth/login?redirect=${encodeURIComponent(backTo)}`

  function openSheet() {
    setError(null)
    setNeedsCode(false)
    setOpen(true)
  }

  async function unlock(): Promise<boolean> {
    const res = await fetch('/api/events/verify-access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventId, code: code.trim() }),
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok && data?.ok) return true
    setError(
      res.status === 429
        ? t('events.password_throttled', { defaultValue: 'Too many attempts. Please try again later.' })
        : t('events.password_incorrect', { defaultValue: 'Incorrect access code. Please try again.' })
    )
    return false
  }

  async function send(e?: React.FormEvent) {
    e?.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (needsCode) {
        if (!code.trim() || !(await unlock())) return
        setNeedsCode(false)
      }
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/attend-request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          // Names are optional: a blank one is listed as "Guest 2", "Guest 3".
          plusOnes: guests.map((g) => ({
            firstName: g.firstName.trim(),
            phone: g.phone.trim() || undefined,
            ...(family && g.child ? { child: true } : {}),
          })),
          note: draw ? '' : note.trim(),
          ...(draw && drawRef ? { drawRef } : {}),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (data?.code === 'access_code_required' && isPasswordProtected) setNeedsCode(true)
        setError(t(attendErrorKey(data?.code)))
        return
      }
      setRequest(data.request)
      setOpen(false)
      showToast({
        type: 'success',
        title: t(draw ? 'draws.event.entered_toast' : 'attend_requests.state.sent_toast'),
        duration: 4000,
      })
      if (draw) load()
    } catch {
      setError(t('attend_requests.errors.generic'))
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/attend-request`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast({ type: 'error', title: t(attendErrorKey(data?.code)) })
        await load()
        return
      }
      const wasPicked = request?.status === 'selected'
      setRequest(null)
      showToast({
        type: 'info',
        title: t(draw ? (wasPicked ? 'draws.event.given_back' : 'draws.event.left') : 'attend_requests.state.cancelled'),
      })
      if (draw) load()
    } catch {
      showToast({ type: 'error', title: t('attend_requests.errors.generic') })
    } finally {
      setBusy(false)
    }
  }

  const primary =
    'block w-full min-h-12 rounded bg-inverse px-5 py-2.5 text-center text-body font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50'
  const secondary =
    'block w-full min-h-12 rounded bg-surface-raised px-5 py-2.5 text-center text-body font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50'

  async function confirmPick() {
    if (busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/events/${encodeURIComponent(eventId)}/attend-request/confirm`, { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast({ type: 'error', title: t(attendErrorKey(data?.code)) })
      } else {
        showToast({ type: 'success', title: t('draws.event.confirmed_toast'), duration: 5000 })
      }
    } catch {
      showToast({ type: 'error', title: t('attend_requests.errors.generic') })
    } finally {
      await load()
      setBusy(false)
    }
  }

  const shareUrl =
    draw && request?.ref_code && typeof window !== 'undefined'
      ? `${window.location.origin}/events/${eventId}?${DRAW_REF_PARAM}=${request.ref_code}`
      : ''

  async function shareLink() {
    if (!shareUrl) return
    const text = t('draws.event.share_text', { title: eventTitle })
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: eventTitle, text, url: shareUrl })
        return
      }
    } catch (e: any) {
      if (e?.name === 'AbortError') return
    }
    try {
      await navigator.clipboard.writeText(shareUrl)
      showToast({ type: 'success', title: t('draws.event.copied') })
    } catch {
      showToast({ type: 'error', title: t('attend_requests.errors.generic') })
    }
  }

  const deadline = (iso: string | null | undefined) =>
    iso ? formatEventDateTime(iso, clockEvent, i18n.language, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''

  if (!userId) {
    return (
      <Link href={loginHref} className={primary}>
        {t(draw ? 'draws.event.sign_in' : 'attend_requests.cta.sign_in')}
      </Link>
    )
  }

  if (!loaded) {
    return <div className="h-12 w-full animate-pulse rounded bg-surface" aria-hidden="true" />
  }

  if (draw) {
    const status = request?.status
    const entries = Math.max(1, Number(request?.entries || 1))
    if (status === 'selected') {
      const by = deadline(request?.confirm_by)
      if (compact) {
        return (
          <div className="flex min-h-12 items-center justify-between gap-3">
            <RequestStatusLabel tone="approved" label={t('draws.event.picked_label')} />
            <button
              type="button"
              onClick={confirmPick}
              disabled={busy}
              className="shrink-0 rounded bg-inverse px-4 py-2.5 text-sm font-semibold text-on-inverse hover:bg-inverse-hover disabled:opacity-50"
            >
              {busy ? t('draws.event.confirming') : t('draws.event.confirm')}
            </button>
          </div>
        )
      }
      return (
        <div className="space-y-3">
          <div>
            <RequestStatusLabel tone="approved" label={t('draws.event.picked_label')} />
            <p className="mt-1.5 text-sm text-fg-muted">{t('draws.event.picked_body', { time: by })}</p>
          </div>
          <button type="button" onClick={confirmPick} disabled={busy} className={primary}>
            {busy ? t('draws.event.confirming') : t('draws.event.confirm')}
          </button>
          <button type="button" onClick={cancel} disabled={busy} className={secondary}>
            {t('draws.event.give_back')}
          </button>
        </div>
      )
    }
    if (status === 'pending') {
      const max = drawInfo?.bonusMax ?? 5
      if (compact) {
        return (
          <div className="flex min-h-12 items-center justify-between gap-3">
            <RequestStatusLabel tone="pending" label={t('draws.event.in_label')} />
            {shareUrl && (
              <button
                type="button"
                onClick={shareLink}
                className="shrink-0 rounded bg-inverse px-4 py-2.5 text-sm font-semibold text-on-inverse hover:bg-inverse-hover"
              >
                {t('draws.event.share')}
              </button>
            )}
          </div>
        )
      }
      return (
        <div className="space-y-3">
          <div>
            <RequestStatusLabel tone="pending" label={t('draws.event.in_label')} />
            <p className="mt-1.5 text-sm text-fg-muted">
              {entries - 1 >= max
                ? t('draws.event.in_body_full', { count: entries })
                : t('draws.event.in_body', { count: entries, max: max - (entries - 1) })}
            </p>
          </div>
          {shareUrl && (
            <button type="button" onClick={shareLink} className={primary}>
              {t('draws.event.share')}
            </button>
          )}
          <button type="button" onClick={cancel} disabled={busy} className={secondary}>
            {t('draws.event.leave')}
          </button>
        </div>
      )
    }
    if (status === 'expired' || status === 'not_selected') {
      const key = status === 'expired' ? 'expired' : 'not_selected'
      return (
        <div className={compact ? 'flex min-h-12 items-center' : ''}>
          <RequestStatusLabel tone="declined" label={t(`draws.event.${key}_label`)} />
          {!compact && <p className="mt-1.5 text-sm text-fg-muted">{t(`draws.event.${key}_body`)}</p>}
        </div>
      )
    }
    if (!request && drawInfo && !drawInfo.open) {
      return (
        <div className="flex min-h-12 items-center justify-center rounded bg-surface px-5 py-2.5 text-center text-body font-semibold text-fg-soft" role="status">
          {t('draws.event.closed')}
        </div>
      )
    }
    // approved: the shared approved state below. No entry yet: the CTA + sheet.
  }

  if (compact && request && request.status !== 'cancelled') {
    const tone = request.status === 'approved' ? 'approved' : request.status === 'declined' ? 'declined' : 'pending'
    return (
      <div className="flex min-h-12 items-center justify-between gap-3">
        <RequestStatusLabel tone={tone} label={t(`attend_requests.state.${tone}_label`)} />
        {tone === 'pending' && (
          <button
            type="button"
            onClick={cancel}
            disabled={busy}
            className="shrink-0 rounded bg-surface-raised px-4 py-2.5 text-sm font-semibold text-fg hover:bg-surface-high disabled:opacity-50"
          >
            {t('attend_requests.state.cancel')}
          </button>
        )}
        {tone === 'approved' && (
          <Link
            href={`/tickets/event/${eventId}`}
            className="shrink-0 rounded bg-inverse px-4 py-2.5 text-sm font-semibold text-on-inverse hover:bg-inverse-hover"
          >
            {t('attend_requests.state.view_tickets')}
          </Link>
        )}
      </div>
    )
  }

  if (request?.status === 'pending') {
    const extra = Math.max(0, Number(request.quantity || 1) - 1)
    return (
      <div className="space-y-3">
        <div>
          <RequestStatusLabel tone="pending" label={t('attend_requests.state.pending_label')} />
          <p className="mt-1.5 text-sm text-fg-muted">
            {extra > 0
              ? t('attend_requests.state.pending_body_plus', { count: extra })
              : t('attend_requests.state.pending_body')}
          </p>
        </div>
        <button type="button" onClick={cancel} disabled={busy} className={secondary}>
          {t('attend_requests.state.cancel')}
        </button>
      </div>
    )
  }

  if (request?.status === 'approved') {
    return (
      <div className="space-y-3">
        <div>
          <RequestStatusLabel tone="approved" label={t('attend_requests.state.approved_label')} />
          <p className="mt-1.5 text-sm text-fg-muted">{t('attend_requests.state.approved_body')}</p>
        </div>
        <Link href={`/tickets/event/${eventId}`} className={primary}>
          {t('attend_requests.state.view_tickets')}
        </Link>
      </div>
    )
  }

  if (request?.status === 'declined') {
    return (
      <div>
        <RequestStatusLabel tone="declined" label={t('attend_requests.state.declined_label')} />
        <p className="mt-1.5 text-sm text-fg-muted">{t('attend_requests.state.declined_body')}</p>
      </div>
    )
  }

  const drawMeta =
    draw && drawInfo && !compact
      ? [
          drawInfo.entrants != null && drawInfo.entrants > 0
            ? t('draws.event.entered', {
                count: drawInfo.entrants,
                n: new Intl.NumberFormat(i18n.language).format(drawInfo.entrants),
              })
            : '',
          drawInfo.closesAt
            ? t('draws.event.closes', {
                when: formatEventDateTime(drawInfo.closesAt, clockEvent, i18n.language, {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                }),
              })
            : '',
        ].filter(Boolean)
      : []

  return (
    <>
      <button type="button" onClick={openSheet} className={primary}>
        {t(draw ? 'draws.event.enter' : 'attend_requests.cta.request')}
      </button>
      {drawMeta.length > 0 && <p className="mt-2 text-center text-sm text-fg-muted">{drawMeta.join(' · ')}</p>}
      <BottomSheet isOpen={open} onClose={() => !busy && setOpen(false)}>
        <form onSubmit={send} className="space-y-6 pb-2">
          <div>
            <h2 className="font-display lowercase italic !text-display !leading-[1.05] text-fg">
              {t(draw ? 'draws.event.sheet_title' : 'attend_requests.sheet.title')}
            </h2>
            <p className="mt-1.5 text-sm text-fg-muted">
              {draw
                ? t('draws.event.sheet_subtitle', { hours: drawInfo?.confirmHours ?? 3 })
                : t('attend_requests.sheet.subtitle')}
            </p>
          </div>

          {allowed > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <span className="text-eyebrow font-bold uppercase tracking-[0.12em] text-fg-subtle">
                  {t('attend_requests.sheet.bringing')}
                </span>
                <div className="flex items-center gap-3 rounded bg-surface px-2 py-1.5">
                  <button
                    type="button"
                    aria-label={t('attend_requests.sheet.decrease')}
                    disabled={guests.length === 0 || busy}
                    onClick={() => setGuests((g) => g.slice(0, -1))}
                    className="grid h-8 w-8 place-items-center rounded bg-surface-raised text-fg hover:bg-surface-high disabled:opacity-40"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="min-w-[96px] text-center text-sm text-fg">
                    {t('attend_requests.sheet.guests', { count: guests.length })}
                    <span className="text-fg-subtle"> · {t('attend_requests.sheet.max', { count: allowed })}</span>
                  </span>
                  <button
                    type="button"
                    aria-label={t('attend_requests.sheet.increase')}
                    disabled={guests.length >= allowed || busy}
                    onClick={() => setGuests((g) => [...g, { firstName: '', phone: '' }])}
                    className="grid h-8 w-8 place-items-center rounded bg-surface-raised text-fg hover:bg-surface-high disabled:opacity-40"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              </div>
              {guests.map((g, i) => (
                <div key={i} className="space-y-2">
                  <label className="block text-sm text-fg-muted">
                    {t('attend_requests.sheet.first_name')}
                    <input
                      value={g.firstName}
                      maxLength={PLUS_ONE_NAME_MAX}
                      autoComplete="off"
                      onChange={(e) =>
                        setGuests((all) => all.map((x, j) => (j === i ? { ...x, firstName: e.target.value } : x)))
                      }
                      placeholder={t('attend_requests.sheet.first_name_placeholder')}
                      className={`${field} mt-1.5`}
                    />
                  </label>
                  {family ? (
                    <label className="flex min-h-11 items-center gap-2 text-sm text-fg-muted">
                      <input
                        type="checkbox"
                        checked={!!g.child}
                        onChange={(e) => setGuests((all) => all.map((x, j) => (j === i ? { ...x, child: e.target.checked } : x)))}
                        className="h-4 w-4 accent-brand-400"
                      />
                      {t('events.family_child', { defaultValue: 'Child' })}
                    </label>
                  ) : (
                    <label className="block text-sm text-fg-muted">
                      {t('attend_requests.sheet.phone')}
                      <input
                        value={g.phone}
                        type="tel"
                        inputMode="tel"
                        autoComplete="off"
                        onChange={(e) =>
                          setGuests((all) => all.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))
                        }
                        placeholder="+509"
                        className={`${field} mt-1.5`}
                      />
                    </label>
                  )}
                </div>
              ))}
            </div>
          )}

          {!draw && (
          <div>
            <div className="flex items-center justify-between">
              <label htmlFor={`attend-note-${eventId}`} className="text-eyebrow font-bold uppercase tracking-[0.12em] text-fg-subtle">
                {t('attend_requests.sheet.note')}
              </label>
              <span className="text-xs tabular-nums text-fg-subtle">
                {note.length}/{ATTEND_NOTE_MAX}
              </span>
            </div>
            <textarea
              id={`attend-note-${eventId}`}
              value={note}
              maxLength={ATTEND_NOTE_MAX}
              rows={3}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('attend_requests.sheet.note_placeholder')}
              className={`${field} mt-2 resize-none`}
            />
          </div>
          )}

          {needsCode && (
            <div>
              <p className="text-sm text-fg-muted">{t('attend_requests.sheet.code_title')}</p>
              <input
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder={t('attend_requests.sheet.code_placeholder')}
                autoComplete="off"
                className={`${field} mt-2`}
              />
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-danger-soft">
              {error}
            </p>
          )}

          <div className="space-y-2">
            <button type="submit" disabled={busy} className={primary}>
              {busy
                ? t('attend_requests.sheet.sending')
                : needsCode
                  ? t('attend_requests.sheet.unlock')
                  : t(draw ? 'draws.event.sheet_send' : 'attend_requests.sheet.send')}
            </button>
            <p className="text-center text-xs text-fg-subtle">
              {t(draw ? 'draws.event.sheet_footnote' : 'attend_requests.sheet.footnote')}
            </p>
          </div>
        </form>
      </BottomSheet>
    </>
  )
}
