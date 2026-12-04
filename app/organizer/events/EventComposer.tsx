'use client'

import { familyMax } from '@/lib/events/family'
import { useEffect, useId, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslation } from 'react-i18next'
// DELIBERATE LAZY FIREBASE — DO NOT MAKE THESE IMPORTS STATIC AGAIN.
//
// The Firebase client SDK is ~444KB of the ~988KB shared bundle. This file is
// the composer behind /create and /organizer/events/[id]/edit, and it only
// touches Firestore inside the save handlers — nothing during render. Every
// Firebase reference below is therefore behind `await import()`, so a reader
// who opens the create form pays for the SDK when they press Save, not when
// the page paints.
//
// The rule that matters: a route only gets lighter when its LAST static
// importer of the SDK is deferred. Re-adding a static `firebase/*` or
// `@/lib/firebase*` import here silently puts the whole 444KB back on
// /create's first load, and a partial deferral measured ~31KB WORSE per route
// than no deferral at all (async-chunk plumbing with none of the payoff).
//
// `firebaseDb` is the shim that handles top-level collections. The raw SDK is
// here too because the shim can't reach subcollections, and the hashed access
// code is written straight to events/{id}/private/access via setDoc.
let _shim: typeof import('@/lib/firebase-db/client') | null = null
// Both loaders wait for the persisted session before handing anything back: the
// Firebase client module is first evaluated HERE, and a write sent before the
// session is restored goes out unauthenticated and is refused by the rules.
const authReady = async () => {
  const { getSignedInUser } = await import('@/lib/firebase/client')
  await getSignedInUser()
}
const getShim = async () => {
  _shim ??= await import('@/lib/firebase-db/client')
  await authReady()
  return _shim.firebaseDb
}

let _fs: Promise<
  [typeof import('firebase/firestore'), typeof import('@/lib/firebase/client')]
> | null = null
/** Cached as a PROMISE, so two concurrent saves share one in-flight import. */
const getFirestore = async () => {
  const [fs, client] = await (_fs ??= Promise.all([
    import('firebase/firestore'),
    import('@/lib/firebase/client'),
  ]))
  await client.getSignedInUser()
  return { ...fs, db: client.db }
}
import { isDemoMode } from '@/lib/demo'
import {
  planTierSync,
  matchSiblingTierIds,
  resolveOrphan,
  isQuantityBelowSold,
  type ExistingTier,
} from '@/lib/tickets/tier-reconcile'
import { isRsvpEvent, rsvpTierFields, rsvpTierToKeep } from '@/lib/tickets/rsvp-tier'
import { useToast } from '@/components/ui/Toast'
import ImageUpload from '@/components/ImageUpload'
import { pairedOriginal } from '@/lib/posterOriginal'
import { isPermissionDenied, shouldRetryWithoutOriginal, withoutOriginal } from '@/lib/events/originalFallback'
import PosterTemplatePicker, { holidayPreviewSrc, makePoster, type PosterFacts, type PosterSpec } from '@/components/organizer/PosterTemplatePicker'
import { holidayDate, holidayPosterSpec, holidayTemplateById, holidayText, occasionsWithTemplates } from '@/lib/holidayTemplates'
import SpotifySongPicker from '@/components/organizer/SpotifySongPicker'
import { usePosterAccent, POSTER_ACCENT_FALLBACK } from '@/components/ui/usePosterAccent'
import GuestEditorSheet from '@/components/organizer/GuestEditorSheet'
import {
  GUEST_ROLES,
  emptyLineupEntry,
  lineupEntryFromRecord,
  lineupEntryToRecord,
  type LineupEntry,
} from '@/lib/lineup'
import {
  guestlistVisibilityFrom,
  showGuestlistFor,
  GUESTLIST_VISIBILITIES,
  type GuestlistVisibility,
} from '@/lib/guestlistVisibility'
import GuestlistVisibilityPicker from '@/components/organizer/GuestlistVisibility'
import FormattingToolbar, { richTextareaChange, richTextareaKeyDown } from '@/components/organizer/FormattingToolbar'
import { DateTimeField } from '@/components/ui/DateTimeField'
import { fromLocalParts, nextEndOnStartChange, toLocalParts } from '@/lib/events/dateTimeDefaults'
import { normalizeEventCurrencyForCountry, type EventCurrency } from '@/lib/currency-policy'
import {
  COMPOSER_COUNTRIES,
  composerCurrencyOptions,
  countryDisplayName,
  currencyAfterCountryChange,
  defaultCityForCountry,
  defaultComposerCurrency,
  defaultPassFeesToBuyer,
  editorBlocksPaidPublish,
  exampleCityForCountry,
  isDefaultCity,
  missingPublishStep,
  pickDefaultComposerCountry,
  publishRequiresServerGate,
  timezoneForEvent,
  composerSeedFromDefaults,
  type ComposerSeed,
  type PublishEligibility,
} from '@/lib/events/composer-country'
import { isPaidAllowed, normalizeSupportedCountry } from '@/lib/country-support'
import AddOnsEditor from '@/components/organizer/AddOnsEditor'
import { savedTierIds, draftsAwaitTierIds, addOnsFromDrafts, draftProblem, draftsFromAddOns, type AddOnDraft } from '@/lib/addons/editor'
import { withStoredMoneyFields } from '@/lib/events/stored-money-fields'
import { incidenceForEvent, priceOrder } from '@/lib/checkout/buyer-pricing'
import { fromCents, MAX_FREE_TICKETS_PER_PERSON } from '@/lib/ticketPricing'
import { allowedPlusOnes, PLUS_ONES_SETTING_MAX } from '@/lib/events/approval'
import { BONUS_ENTRIES_MAX, DRAW_CONFIRM_HOURS_DEFAULT, DRAW_CONFIRM_HOURS_OPTIONS, drawConfirmHours } from '@/lib/draws/rules'
import { nationalDayForEventDate, nationalDayName } from '@/lib/nationalDays'
import { ideaById, ideaDate, ideaText, parseOccasion, posterOccasion, type OccasionKey } from '@/lib/occasions'
import OccasionPicker from '@/components/occasions/OccasionPicker'
import { isBelowMinPaidPrice, MIN_PAID_PRICE_ERROR_CODE, minPaidPriceFor } from '@/lib/min-paid-price'
import { canLeaveDoorMode, composerModeOf, doorTierSaveFields, lowestDoorPrice, tierEditorPrice, type ComposerMode } from '@/lib/events/door-mode'
import { TIER_SETS, isUntouchedDraft, tierNameFor, tierSetLabel, type TierSet } from '@/lib/ticketTypes'
// The sanctioned editorial section heading (font-display, lowercase, italic).
// Hand-rolled bold sans headings read as off-brand — see EditorialRails.
import { SectionHeader } from '@/components/ui/EditorialRails'
import {
  AGE_POLICIES,
  DRESS_CODE_MAX,
  VENUE_ACCESSIBILITY,
  VENUE_FACILITIES,
  VENUE_SETTINGS,
  amenityKeysOf,
  venueDetailsCount,
  venueDetailsFields,
  venueDetailsOf,
  type VenueDetails,
} from '@/lib/events/venue-details'
import { EVENT_LANGUAGES, cleanEventLanguages, eventLanguageLabel, type EventLanguage } from '@/lib/event-languages'
import type { FlyerRead } from '@/lib/flyer/parse'
import RegistrationQuestionsEditor from '@/components/registration-questions/RegistrationQuestionsEditor'
import { normalizeQuestions, questionProblem, type RegistrationQuestion } from '@/lib/registration-questions/questions'
import { useOrgRole } from '@/components/organizer/OrgRoleProvider'
import { POSTER_ALT_MAX, cleanPosterAlt } from '@/lib/posterAlt'
import RefundCapacityFields from '@/components/organizer/RefundCapacityFields'
import { composerChipCls } from '@/components/organizer/composerStyles'
import { draftFromPolicy, normalizeRefundPolicy, policyFromDraft, refundPolicySnapshot, type RefundPolicyDraft } from '@/lib/tickets/refundPolicy'
import { capacityTotalOf, validateCapacityTotal } from '@/lib/events/capacityTotal'
import { fromWallClockCarrier, isValidZone, isoToZonedInput, toWallClockCarrier, toZonedParts, zoneLabel, zonedInputToIso, zonedPartsToIso } from '@/lib/events/zonedTime'
import {
  Accessibility,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Link2,
  Globe,
  Image as ImageIcon,
  Info,
  Languages,
  Lock,
  MapPin,
  MoreVertical,
  Palette,
  Pencil,
  Plus,
  Repeat,
  ScanText,
  Settings,
  SlidersHorizontal,
  Tag,
  Ticket,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
  Youtube,
  ShoppingBag,
  Eye,
  EyeOff,
  ClipboardList,
} from 'lucide-react'

const CATEGORIES = [
  'Concert',
  'Party',
  'Festival',
  'Conference',
  'Workshop',
  'Sports',
  'Theater',
  'Other',
]


// Recurring-event cadence options for the "Repeats" selector (create-only).
type Recurrence = 'none' | 'daily' | 'weekly' | 'monthly'
const RECURRENCE_OPTIONS: { value: Recurrence; label: string }[] = [
  { value: 'none', label: 'Never' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]
/** Hard cap on how many occurrences a single recurring series may generate. */
const MAX_RECURRENCE_COUNT = 52

/**
 * Shift a base datetime by `i` steps of the given cadence, preserving the
 * time-of-day. Monthly steps clamp the day-of-month to the target month's
 * length (e.g. Jan 31 + 1 month → Feb 28/29) so no occurrence rolls into the
 * following month. Mirrors mobile/lib/api/events.ts:shiftDateByRecurrence.
 */
function shiftDateByRecurrence(base: Date, cadence: 'daily' | 'weekly' | 'monthly', i: number, zone?: string): Date {
  // Stepped on the VENUE's calendar (a wall-clock carrier in its zone), so a
  // weekly 7:00 PM stays 7:00 PM local across a daylight-saving change.
  const zoned = !!zone && isValidZone(zone)
  const d = zoned ? toWallClockCarrier(base, zone as string) : new Date(base.getTime())
  if (cadence === 'daily') {
    d.setDate(d.getDate() + i)
  } else if (cadence === 'weekly') {
    d.setDate(d.getDate() + i * 7)
  } else {
    const day = d.getDate()
    d.setDate(1)
    d.setMonth(d.getMonth() + i)
    const lastDayOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
    d.setDate(Math.min(day, lastDayOfMonth))
  }
  return zoned ? fromWallClockCarrier(d, zone as string) : d
}

/**
 * SHA-256 hex of a string, computed client-side via the Web Crypto API. Used to
 * hash the trimmed access code before it is written to the private/access
 * subdoc. The plaintext code is NEVER stored or logged.
 */
async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

interface EventComposerProps {
  /** The org the event belongs to (organizer_id): the owner's uid. */
  userId: string
  /** The signed-in member doing the work, stamped as created_by on new events. Defaults to userId. */
  actorId?: string
  isVerified?: boolean
  verificationStatus?: string
  /** When provided, the composer runs in EDIT mode (prefilled + updates this event). */
  event?: any
  /** Existing ticket tiers for the event being edited. */
  initialTiers?: TicketTier[]
  /**
   * GUEST mode (/create): anyone can compose the whole event signed out. The
   * form autosaves to localStorage; the save button routes through sign-up
   * (or the become-organizer step when `authed`), and /organizer/events/new
   * restores the draft afterwards — nothing typed is lost to the login wall.
   */
  guest?: boolean
  /** Guest mode only: the visitor IS signed in, just not an organizer yet. */
  authed?: boolean
  /**
   * CREATE only: the country a new event starts in (the organizer's declared
   * market / default country). Any value; unknown resolves to Haiti. Edit mode
   * always uses the event's own stored country.
   */
  defaultCountry?: string
  /** CREATE only: the organizer's default city, used when it belongs to `defaultCountry`. */
  defaultCity?: string
  /**
   * CREATE only: Settings > Event defaults (default_currency, default_timezone,
   * default_categories, default_country). Each is validated against the
   * event's country (composerSeedFromDefaults) before it prefills anything.
   */
  orgDefaults?: Record<string, any> | null
  /**
   * CREATE only: start tagged for this occasion (lib/occasions), from an
   * occasion page's "Add an event" (?occasion=). Unknown keys are ignored.
   */
  initialOccasion?: string | null
  /**
   * CREATE only: an occasion idea (lib/occasions OCCASION_IDEAS id, ?idea=)
   * that fills the title, a line of description, the category, the occasion
   * and a date inside it.
   */
  initialIdea?: string | null
  /**
   * CREATE only: a holiday poster template (lib/holidayTemplates id,
   * ?holiday=) to start from: its poster applied (photo, layout, colour) and,
   * without an idea, its title, line, category, occasion and date. An idea
   * that names a template (OccasionIdea.poster) applies it the same way.
   */
  initialHoliday?: string | null
}

/** Where a signed-out composition survives the trip through sign-up. */
const DRAFT_KEY = 'tikem:event-draft'

/**
 * Stored `total_quantity` for a tier the organizer declared UNLIMITED. Every
 * reader (selector, the three payment routes) answers "is there stock left?"
 * with `total_quantity - sold_quantity > 0`, so an unlimited tier needs a
 * quantity large enough to never run out rather than a special case in each
 * reader. 1,000,000 is mobile's sentinel — see
 * mobile/screens/organizer/CreateEventFlowRefactored.tsx:UNLIMITED_SENTINEL.
 * The explicit `unlimited: true` flag rides along so the UI can say "Unlimited"
 * instead of "1000000".
 */
const UNLIMITED_QTY = 1000000

interface TicketTier {
  /** Local row key (React key, open/menu state). NOT the Firestore doc id. */
  id: string
  /**
   * The `ticket_tiers` doc this row was loaded from. Absent for a row added in
   * this session (or a duplicate). Saving UPDATES this doc in place, so its
   * sold count and every ticket's `tier_id` stay valid.
   */
  docId?: string
  /** Already sold against `docId` — the floor for the quantity field. */
  soldQuantity?: number
  name: string
  price: string
  qty: string
  /** Optional per-tier SALE window, stored as ISO 8601 strings ('' = no bound). */
  salesStart?: string
  salesEnd?: string
  /**
   * Optional per-tier ENTRY (validity) window — when this ticket admits the
   * holder, distinct from when it can be bought. ISO 8601 strings ('' = admits
   * anytime). Matches mobile's valid_from / valid_until contract.
   */
  validFrom?: string
  validUntil?: string
  /** Per-tier blurb shown next to the ticket at checkout (mobile parity). */
  description?: string
  /**
   * The organizer said "this one is free" OUT LOUD. Kept as its own flag rather
   * than inferred from `price === '0'`, because a blank price must stay an
   * error (a giveaway you never asked for) instead of quietly meaning free.
   */
  free?: boolean
  /** No cap on how many of this tier exist (stored as the sentinel above). */
  unlimited?: boolean
  /** Max of THIS tier one order may contain ('' = no per-tier cap). */
  maxPerOrder?: string
  /** Hidden from the public selector — persisted as `is_active: false`. */
  hidden?: boolean
  /** Per-tier waitlist (VIP can sell out while GA hasn't). */
  waitlist?: boolean
}

const pad2 = (n: number) => String(n).padStart(2, '0')
/** Split an ISO datetime into local 'yyyy-MM-dd' + 'HH:mm' strings for the pickers. */
/** A stored event's zone: its own `timezone`, else derived from its place; '' when unknown. */
function storedEventZone(e: any): string {
  if (!e) return ''
  if (isValidZone(e.timezone)) return e.timezone
  return timezoneForEvent(e.country, e.is_online ? '' : e.city || '')
}

/**
 * Event times are entered and shown as the VENUE's wall clock (the event's
 * zone, lib/events/zonedTime), never the organizer's device zone: a Montréal
 * organizer typing 7:00 PM for a Port-au-Prince event means 7:00 PM in
 * Port-au-Prince. Without a valid zone these fall back to the device.
 */
function splitISO(iso?: string | null, zone?: string): { date: string; time: string } {
  if (!iso) return { date: '', time: '' }
  if (zone && isValidZone(zone)) return toZonedParts(iso, zone) || { date: '', time: '' }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { date: '', time: '' }
  return {
    date: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
    time: `${pad2(d.getHours())}:${pad2(d.getMinutes())}`,
  }
}

/** ISO string → value for a `<input type="datetime-local">` (local time), or ''. */
function isoToLocalInput(iso?: string | null, zone?: string): string {
  if (!iso) return ''
  if (zone && isValidZone(zone)) return isoToZonedInput(iso, zone)
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** `datetime-local` value → ISO string, or null when empty/invalid. */
function localInputToISO(local?: string, zone?: string): string | null {
  if (!local) return null
  if (zone && isValidZone(zone)) return zonedInputToIso(local, zone)
  const d = new Date(local)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

const makeId = () => Math.random().toString(36).slice(2, 9)

/**
 * Three steps, and how far along the form is.
 *
 * Not a wizard: the form stays one page, because an organizer editing a live
 * event should not have to walk a flow to change a price. This is a read-out
 * of what is still missing, so "why can't I publish yet" is answerable at a
 * glance instead of by scrolling.
 */
function FormProgress({ done, total, underTabs = false }: { done: number; total: number; underTabs?: boolean }) {
  const { t } = useTranslation('common')
  return (
    /**
     * Four quarters, no words, pinned under the navbar.
     *
     * It began as three labelled steps (BASICS / TICKETS / POSTER) with a "2/3"
     * counter, buried at the top of the form's own column. The owner asked for
     * the labels gone and the bar moved to the top of the PAGE: "instead of
     * each item they should represent percent completion... the last one only
     * lights up after 100%". So it is a progress meter now, not a stepper —
     * the segments do not name anything, they just fill.
     *
     * The offset is `var(--chrome-h)`, not a literal: the public Navbar is
     * h-14 / sm:h-16 but /organizer swaps in OrganizerTopNav at a flat h-14,
     * and a hard-coded top-16 left an 8px stripe of page showing between the
     * two there. globals.css owns the value. Page colour rather
     * than a lifted surface, and no bottom hairline, because a sticky bar in
     * either of those sits a few pixels under the navbar's border and reads as
     * a seam across the page — a mistake this codebase has already made once.
     */
    // Editing, the page also pins the event's own tab row (EventTabs,
    // --event-tabs-h) under the navbar: sit below it, or this bar covers the tabs.
    <div
      className={`sticky z-30 bg-canvas/90 backdrop-blur-xl ${
        underTabs ? 'top-[calc(var(--chrome-h)+var(--event-tabs-h))]' : 'top-[var(--chrome-h)]'
      }`}
    >
      <div
        className="mx-auto flex max-w-5xl gap-1.5 px-4 py-3 sm:px-6 lg:px-8"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((done / total) * 100)}
        aria-label={t('composer.progressLabel', { defaultValue: 'Event setup progress' })}
      >
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i}
            // The unlit segments were `bg-surface-high`, which at 1px on a black
            // page is about #1f1f1f — invisible. The bar then read as one
            // short teal line rather than one quarter of four, which is the
            // entire thing it is meant to communicate. /20 keeps the track
            // quiet but present.
            className={`h-1 flex-1 rounded transition-colors duration-300 ${
              i < done ? 'bg-brand-400' : 'bg-fg/20'
            }`}
          />
        ))}
      </div>
    </div>
  )
}

/* ----------------------------- small UI atoms ----------------------------- */

function Toggle({
  on,
  onChange,
  label,
  disabled = false,
}: {
  on: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      // House rule: teal is a sparing ACCENT, never a fill. The on-state is a
      // white track with a dark knob (the reference composer's own treatment).
      className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${on ? 'border-white bg-inverse' : 'border-line-strong bg-surface-high'} disabled:cursor-not-allowed disabled:opacity-40`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full shadow transition-all ${on ? 'left-[22px] bg-black' : 'left-0.5 bg-inverse'}`}
      />
    </button>
  )
}

/**
 * Chips: on is a white fill (never teal), off is a fill too, not a hairline
 * ring. 30px of ink with a 44px touch target from an ::after; shared with the
 * composer's sections in their own files (components/organizer/composerStyles).
 */
const chipCls = composerChipCls

/**
 * A state read-out that is a DOT plus a label — never a filled status pill
 * (house rule). Used for a tier's "Free" / "Hidden" / "Unlimited" states.
 */
function DotLabel({ children, tone = 'muted' }: { children: React.ReactNode; tone?: 'muted' | 'warn' }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs text-fg-muted">
      <span
        aria-hidden="true"
        className={`h-1.5 w-1.5 rounded-full ${tone === 'warn' ? 'bg-warning-soft' : 'bg-brand-400'}`}
      />
      {children}
    </span>
  )
}

/**
 * The one accessible info popover the composer reuses everywhere a paragraph of
 * explanation used to sit permanently on screen. No library: a button that owns
 * `aria-expanded` + `aria-describedby`, closes on Escape (returning focus) and
 * on a click outside.
 */
function InfoPopover({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const wrapRef = useRef<HTMLSpanElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        btnRef.current?.focus()
      }
    }
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  }, [open])

  return (
    <span ref={wrapRef} className="relative inline-flex">
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        aria-label={label}
        className="inline-flex h-5 w-5 items-center justify-center rounded text-fg-subtle transition-colors hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-fg/50 bg-surface-raised"
      >
        <Info className="h-3 w-3" />
      </button>
      {open && (
        <span
          id={id}
          role="note"
          className="absolute left-0 top-7 z-30 w-64 rounded-xl bg-surface-raised-solid px-3 py-2.5 text-xs leading-relaxed text-fg-soft shadow-xl"
        >
          {text}
        </span>
      )}
    </span>
  )
}

function SectionTitle({
  icon: Icon,
  children,
  right,
  info,
}: {
  icon: any
  children: string
  right?: React.ReactNode
  info?: string
}) {
  return (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
      <span className="flex min-w-0 items-center gap-2">
        <Icon className="h-[18px] w-[18px] shrink-0 text-fg-subtle" />
        {/* The sanctioned editorial heading, scaled down for a form column and
            with its own bottom margin neutralised (the row owns the spacing). */}
        <span className="min-w-0 [&_h2]:!text-[clamp(20px,2.6vw,26px)] [&>div]:mb-0">
          <SectionHeader title={children} />
        </span>
        {info && <InfoPopover label={`${children}, more information`} text={info} />}
      </span>
      {right}
    </div>
  )
}

/**
 * Posh-style event composer: the page IS the event, edited inline on a single
 * screen (no wizard). Powers BOTH creating a new event and editing an existing
 * one — pass an `event` (and `initialTiers`) to run in edit mode, where Save
 * updates the event and the publish control toggles its live state.
 */
export default function EventComposer({
  userId,
  actorId,
  isVerified = false,
  event,
  initialTiers,
  guest = false,
  authed = false,
  defaultCountry,
  defaultCity,
  orgDefaults,
  initialOccasion,
  initialIdea,
  initialHoliday,
}: EventComposerProps) {
  // Payout and verification links are the org owner's to follow (owner_only);
  // a team member sees the notice without a link to a page that would bounce them.
  // Outside the organizer portal (guest composer) there is no org context: treat as owner.
  const isOrgOwner = useOrgRole()?.isOwner ?? true
  const { t: tx } = useTranslation('organizer')
  const router = useRouter()
  const { showToast } = useToast()
  const { t, i18n } = useTranslation('common')
  const { t: te } = useTranslation('events')

  const isEdit = !!event
  // The stored event's own zone: its times read back as the venue's wall clock.
  const initialZone = storedEventZone(event)
  const start0 = splitISO(event?.start_datetime, initialZone)
  const end0 = splitISO(event?.end_datetime, initialZone)

  // Core
  const [sellMode, setSellMode] = useState<ComposerMode>(
    // Pay at the door (`pay_at_door` or door-priced tiers), else RSVP (`is_rsvp`,
    // or the web's older marker `ticket_name: 'RSVP'`), else tickets.
    isEdit ? (isRsvpEvent(event) && !event?.pay_at_door ? 'rsvp' : composerModeOf(event)) : 'tickets'
  )
  const [doorLockNotice, setDoorLockNotice] = useState(false)
  /** Tickets and pay-at-the-door both edit tier rows; RSVP has none. */
  const hasTierRows = sellMode === 'tickets' || sellMode === 'door'
  // An occasion idea to start from (create only), read once.
  const [ideaSeed] = useState(() => {
    const idea = event ? null : ideaById(initialIdea)
    if (!idea) return null
    const lang = (i18n.language || 'en').slice(0, 2)
    return { ...ideaText(idea, lang), category: idea.category, occasion: idea.occasion, date: ideaDate(idea), time: idea.time }
  })
  // A holiday poster template to start from (create only): ?holiday=, or the
  // one the idea names. Without an idea it also fills the facts.
  const [holidaySeed] = useState(() => {
    if (event) return null
    const tpl = holidayTemplateById(initialHoliday) || holidayTemplateById(ideaById(initialIdea)?.poster)
    if (!tpl) return null
    const lang = (i18n.language || 'en').slice(0, 2)
    return { tpl, ...holidayText(tpl, lang), category: tpl.category, occasion: tpl.occasion, date: holidayDate(tpl), time: tpl.time }
  })
  const factSeed = ideaSeed ? null : holidaySeed
  const [title, setTitle] = useState(event?.title || ideaSeed?.title || factSeed?.title || '')
  const [summary, setSummary] = useState(event?.summary || factSeed?.subtitle || '')
  const [showSummary, setShowSummary] = useState(!!(event?.summary || factSeed?.subtitle))
  const [bannerUrl, setBannerUrl] = useState(event?.banner_image_url || '')
  // "Make a poster": the photo a template is drawn on. Kept apart from
  // bannerUrl so re-opening the picker after applying a template starts from
  // the organizer's own photo, not from the poster it already made.
  const [posterOpen, setPosterOpen] = useState(false)
  // The template behind the current poster (stored on the event as
  // poster_template), so a save redraws it with the event's CURRENT title,
  // date, venue and lineup — a poster made before the date was set would
  // otherwise advertise the wrong day.
  const [posterSpec, setPosterSpec] = useState<PosterSpec | null>(() => {
    const p = event?.poster_template
    if (p && typeof p.template === 'string') {
      return {
        template: p.template,
        palette: Number(p.palette) || 0,
        photo: p.photo || null,
        ...(p.treatment ? { treatment: p.treatment } : {}),
        ...(p.holiday ? { holiday: p.holiday } : {}),
      }
    }
    return holidaySeed ? holidayPosterSpec(holidaySeed.tpl) : null
  })
  // The photo the flyer was cropped from and the framing (lib/posterOriginal),
  // remembered WITH the flyer it belongs to: once the flyer is anything else
  // (a library pick, a template) it no longer applies and is not saved.
  const [posterOriginal, setPosterOriginal] = useState<{ for: string; url: string | null; crop: unknown } | null>(() =>
    event?.banner_image_url
      ? { for: event.banner_image_url, url: (event as any).banner_original_url || null, crop: (event as any).banner_crop || null }
      : null
  )
  const keptOriginal = pairedOriginal(bannerUrl, posterOriginal, !!posterSpec)
  const [posterPhoto, setPosterPhoto] = useState<string>(() => {
    const b = event?.banner_image_url || ''
    return b.includes('/posters/') ? '' : b
  })

  // Dates
  const [startDate, setStartDate] = useState(start0.date || ideaSeed?.date || factSeed?.date || '')
  const [startTime, setStartTime] = useState(start0.time || ideaSeed?.time || factSeed?.time || '')
  const [endDate, setEndDate] = useState(end0.date)
  const [endTime, setEndTime] = useState(end0.time)
  // Recurrence is create-only; editing never regenerates a series, so the
  // control is hidden in edit mode (mobile parity). A stored is_recurring on the
  // event doc is preserved on edit but not acted upon.
  const [recurrence, setRecurrence] = useState<Recurrence>('none')
  const [recurrenceCount, setRecurrenceCount] = useState(4)
  // How the series length is bounded: 'count' generates N occurrences; 'until'
  // steps by cadence until (and including) recurrenceEndDate (capped at 52).
  const [recurrenceMode, setRecurrenceMode] = useState<'count' | 'until'>('count')
  const [recurrenceEndDate, setRecurrenceEndDate] = useState('')

  // Details
  const [showDescription, setShowDescription] = useState(!!(event?.description || ideaSeed?.description))
  const [description, setDescription] = useState(event?.description || ideaSeed?.description || '')
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const [address, setAddress] = useState(event?.address || '')
  const [venueName, setVenueName] = useState(event?.venue_name || '')
  // Venue details (parking, step-free…, age, dress code): all optional, shown
  // on the event page under "good to know" (lib/events/venue-details).
  const [venueDetails, setVenueDetails] = useState<VenueDetails>(() => venueDetailsOf(event))
  const patchVenueDetails = (patch: Partial<VenueDetails>) => setVenueDetails((d) => ({ ...d, ...patch }))
  // Folded by default: one quiet row with a count (premium = quiet).
  const [venueDetailsOpen, setVenueDetailsOpen] = useState(false)
  // The language(s) the event is held in (lib/event-languages). Several may be
  // picked (Kreyòl + English); empty means "not specified", never guessed.
  const [eventLanguages, setEventLanguages] = useState<EventLanguage[]>(() => cleanEventLanguages((event as any)?.languages))
  // Saved event defaults, for a NEW event in its starting country only.
  // Computed once: the defaults seed the first render and never re-apply.
  const [seed] = useState<ComposerSeed>(() =>
    isEdit || guest
      ? {}
      : composerSeedFromDefaults(orgDefaults, pickDefaultComposerCountry(defaultCountry), CATEGORIES)
  )
  const seedCountry = pickDefaultComposerCountry(defaultCountry)
  const [category, setCategory] = useState(event?.category || ideaSeed?.category || factSeed?.category || seed.category || 'Concert')
  const [isOnline, setIsOnline] = useState(!!event?.is_online)

  // Country — decides the currency, the default fee incidence, the timezone
  // and which payout rail (and so which publish gate) the event goes through.
  // A NEW event starts in the organizer's own market; an EDIT always shows the
  // event's stored country and never changes it (withStoredMoneyFields keeps
  // the stored value on save, and firestore.rules locks it once tickets sell).
  // A stored event with no country is a legacy Haiti event.
  const [country, setCountry] = useState<string>(() =>
    isEdit
      ? normalizeSupportedCountry(event?.country) || 'HT'
      : pickDefaultComposerCountry(defaultCountry)
  )
  const [city, setCity] = useState<string>(() => {
    if (isEdit) return event?.city || ''
    // The organizer's default city only when it belongs to the starting country.
    if (defaultCity && pickDefaultComposerCountry(defaultCountry) === country) return defaultCity
    return defaultCityForCountry(country)
  })

  // Currency — follows the country: HT may price in HTG or USD (attendee views
  // default to HTG, so new Haiti events start in HTG), US in USD, CA in CAD,
  // FR in EUR. Edit mode keeps the stored choice, normalised for its country.
  const allowedCurrencies = composerCurrencyOptions(country)
  const [currency, setCurrency] = useState<EventCurrency>(() =>
    isEdit
      ? normalizeEventCurrencyForCountry(country, event?.currency || defaultComposerCurrency(country))
      : normalizeEventCurrencyForCountry(country, seed.currency || defaultComposerCurrency(country))
  )

  // Tickets — multiple tiers.
  // The event-level `enable_waitlist` is the LEGACY granularity: it is the
  // fallback each tier's own waitlist flag hydrates from, so an existing event
  // that had the event-wide waitlist on keeps it on, per tier, and re-saving
  // writes the event flag back (see buildEventData).
  const [tiers, setTiers] = useState<TicketTier[]>(
    initialTiers && initialTiers.length > 0
      ? initialTiers.map((t) => {
          const unlimited =
            !!(t as any).unlimited || Number((t as any).qty ?? 0) >= UNLIMITED_QTY
          return {
            ...t,
            docId: (t as any).docId || undefined,
            soldQuantity: Math.max(0, Number((t as any).soldQuantity ?? (t as any).sold_quantity ?? 0) || 0),
            salesStart: isoToLocalInput((t as any).salesStart ?? (t as any).sales_start, initialZone),
            salesEnd: isoToLocalInput((t as any).salesEnd ?? (t as any).sales_end, initialZone),
            validFrom: isoToLocalInput((t as any).validFrom ?? (t as any).valid_from, initialZone),
            validUntil: isoToLocalInput((t as any).validUntil ?? (t as any).valid_until, initialZone),
            description: String((t as any).description ?? '') || '',
            free: Number(t.price ?? 0) === 0,
            unlimited,
            qty: unlimited ? '' : String(t.qty ?? ''),
            maxPerOrder:
              Number((t as any).maxPerOrder ?? (t as any).max_per_order ?? 0) > 0
                ? String((t as any).maxPerOrder ?? (t as any).max_per_order)
                : '',
            hidden: ((t as any).hidden ?? (t as any).is_active === false) === true,
            waitlist:
              (t as any).waitlist ?? (t as any).enable_waitlist ?? !!event?.enable_waitlist,
          }
        })
      : [{ id: makeId(), name: 'General Admission', price: '10', qty: '100', free: false }]
  )

  // Registration questions (lib/registration-questions): asked at checkout, saved on the event.
  const [registrationQuestions, setRegistrationQuestions] = useState<RegistrationQuestion[]>(() =>
    normalizeQuestions((event as any)?.registration_questions)
  )

  // A name on every ticket (lib/tickets/holder-names), or one name per order.
  // Absent on the event means per ticket (Stephanie, 2026-12-02: "the default
  // should be per person").
  const [namePerTicket, setNamePerTicket] = useState<boolean>(() => (event as any)?.ticket_names !== 'per_order')

  // Add-ons (lib/addons/addOns.ts): extras sold with tickets, saved on the event.
  const [addOnDrafts, setAddOnDrafts] = useState<AddOnDraft[]>(() => draftsFromAddOns((event as any)?.add_ons, initialZone))

  /** Which tier's detail panel is expanded (null = all collapsed, the default). */
  const [openTierId, setOpenTierId] = useState<string | null>(null)
  /** Which tier's overflow (⋮) menu is open. */
  const [menuTierId, setMenuTierId] = useState<string | null>(null)

  const addTier = () => {
    const id = makeId()
    setTiers((prev) => [...prev, { id, name: '', price: '', qty: '100', free: false }])
    setOpenTierId(id)
  }
  // A ready-made set (lib/ticketTypes): fills a fresh draft, otherwise adds
  // after what is there. New rows copy the first tier's price, quantity and
  // free flag; every name stays editable.
  const applyTierSet = (set: TierSet) =>
    setTiers((prev) => {
      const base = prev[0]
      const fresh: TicketTier[] = set.names.map((n) => ({
        id: makeId(),
        name: tierNameFor(n, i18n.language),
        price: base?.price ?? '',
        qty: base?.qty ?? '100',
        free: !!base?.free,
        unlimited: !!base?.unlimited,
      }))
      return isUntouchedDraft(prev) ? fresh : [...prev, ...fresh]
    })
  // A free event with several kinds of guests: the tickets canvas, every tier
  // at 0 (the event stays free; guests pick a type when they RSVP).
  const switchRsvpToTypes = () => {
    setSellMode('tickets')
    setTiers((prev) =>
      isUntouchedDraft(prev) ? [{ ...prev[0], name: prev[0]?.name || '', price: '0', free: true }] : prev
    )
  }
  const updateTier = (id: string, patch: Partial<TicketTier>) =>
    setTiers((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)))
  const removeTier = (id: string) =>
    setTiers((prev) => (prev.length > 1 ? prev.filter((t) => t.id !== id) : prev))
  /**
   * Duplicate a tier — the most-wanted action while building GA → VIP → Table.
   * Everything but the identity is copied; the copy lands directly after its
   * source and opens, so the only thing left to do is rename and reprice it.
   */
  const duplicateTier = (id: string) => {
    setTiers((prev) => {
      const i = prev.findIndex((t) => t.id === id)
      if (i < 0) return prev
      const copyId = makeId()
      const copy: TicketTier = {
        ...prev[i],
        id: copyId,
        // A copy is a NEW tier: it must not inherit the source's doc or sales.
        docId: undefined,
        soldQuantity: 0,
        name: `${prev[i].name || ''}`.trim(),
      }
      setOpenTierId(copyId)
      return [...prev.slice(0, i + 1), copy, ...prev.slice(i + 1)]
    })
    setMenuTierId(null)
  }
  /**
   * Free is stated, not inferred: flipping it on sets the price to 0, flipping
   * it off clears the field so the organizer must type a real price (a blank
   * price stays a validation error, never a silent giveaway).
   */
  const toggleFreeTier = (id: string, free: boolean) =>
    updateTier(id, { free, price: free ? '0' : '' })
  /** Unlimited clears the quantity field; turning it off restores a real cap. */
  const toggleUnlimitedTier = (id: string, unlimited: boolean) =>
    updateTier(id, { unlimited, qty: unlimited ? '' : '100' })

  /**
   * ADVANCED SETTINGS — collapsed by default (mobile parity: `advancedOpen`).
   * Title, dates, location and tickets are always open; everything else — the
   * repeat plan, features, media, poster theme, page settings and the password
   * gate — waits behind one control instead of shouting on first load.
   */
  const [advancedOpen, setAdvancedOpen] = useState(false)

  // The open ⋮ tier menu dismisses on Escape and on any click outside it.
  useEffect(() => {
    if (!menuTierId) return
    const onDown = (e: MouseEvent) => {
      const el = e.target as HTMLElement | null
      if (el && el.closest('[data-tier-menu]')) return
      setMenuTierId(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuTierId(null)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menuTierId])

  // Guestlist — artists / hosts / performers joining the event (the lineup)
  const [guests, setGuests] = useState<LineupEntry[]>(
    Array.isArray(event?.guestlist) ? event.guestlist.map(lineupEntryFromRecord) : []
  )

  // The facts a poster template is drawn with, from the form as it is now.
  const posterFacts = (): PosterFacts => ({
    title: title.trim() || t('composer.posterTemplates.sampleTitle', { defaultValue: 'Your event' }),
    date: startDate || new Date().toISOString().slice(0, 10),
    time: startTime || '20:00',
    venue: venueName,
    city,
    lineup: guests.map((g) => g.name).filter(Boolean),
    country,
  })

  // Started from a holiday template: show its live preview straight away,
  // then store it as a real poster (a save redraws it from posterSpec anyway).
  useEffect(() => {
    if (!holidaySeed || isEdit) return
    const lang = (i18n.language || 'ht').slice(0, 2)
    setBannerUrl(holidayPreviewSrc(posterFacts(), holidaySeed.tpl, lang))
    let alive = true
    makePoster(posterFacts(), holidayPosterSpec(holidaySeed.tpl), lang)
      .then((url) => {
        if (alive) setBannerUrl((cur: string) => (cur.startsWith('/api/posters/preview') ? url : cur))
      })
      .catch(() => {
        /* the preview stays; the save draws it */
      })
    return () => {
      alive = false
    }
    // Once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The entry currently open in the editor sheet — a fresh one when adding, a
  // copy of an existing one when editing. Editing works on a COPY so Cancel
  // genuinely discards: mutating the row in place would leave half-typed edits
  // behind on dismiss.
  const [guestDraft, setGuestDraft] = useState<LineupEntry | null>(null)
  const [guestDraftIsNew, setGuestDraftIsNew] = useState(true)

  const openNewGuest = () => {
    setGuestDraft(emptyLineupEntry())
    setGuestDraftIsNew(true)
  }
  const openEditGuest = (g: LineupEntry) => {
    setGuestDraft({ ...g })
    setGuestDraftIsNew(false)
  }
  const patchGuestDraft = (patch: Partial<LineupEntry>) =>
    setGuestDraft((prev) => (prev ? { ...prev, ...patch } : prev))

  const saveGuestDraft = () => {
    setGuests((prev) => {
      if (!guestDraft) return prev
      const entry = { ...guestDraft, name: guestDraft.name.trim() }
      if (!entry.name) return prev
      return guestDraftIsNew
        ? [...prev, entry]
        : prev.map((g) => (g.id === entry.id ? entry : g))
    })
    setGuestDraft(null)
  }
  const removeGuest = (id: string) => setGuests((prev) => prev.filter((g) => g.id !== id))

  // Reorder: a lineup is a running order, so the order the organizer types in
  // is meaningful and must be adjustable without deleting and re-adding.
  const moveGuest = (id: string, dir: -1 | 1) =>
    setGuests((prev) => {
      const i = prev.findIndex((g) => g.id === id)
      const j = i + dir
      if (i < 0 || j < 0 || j >= prev.length) return prev
      const next = prev.slice()
      ;[next[i], next[j]] = [next[j], next[i]]
      return next
    })

  // Visibility extras
  // Three states, not a boolean — see lib/guestlistVisibility. Legacy events
  // carry only `show_guestlist`, which the resolver folds in.
  const [guestlistVisibility, setGuestlistVisibility] = useState<GuestlistVisibility>(() =>
    guestlistVisibilityFrom((event ?? {}) as any)
  )
  const [showOnExplore, setShowOnExplore] = useState(event?.show_on_explore ?? true)
  // "Show how many are going": print the count whatever the capacity (lib/socialProof).
  const [showGoingCount, setShowGoingCount] = useState<boolean>(event?.show_going_count === true)
  // Password gate — public flag on the doc; the secret lives hashed in the
  // private/access subdoc, never on the event doc. The code input stays blank in
  // edit mode (the hash is write-only), so a blank code on save keeps it.
  const [passwordProtected, setPasswordProtected] = useState(!!event?.is_password_protected)
  const [accessCode, setAccessCode] = useState('')
  // Approval lists (docs/specs/approval-lists-and-plus-ones.md): guests request
  // and the organizer approves. FREE events only in v1, so it is forced off
  // (and the toggle disabled) whenever any tier costs money.
  const [requiresApproval, setRequiresApproval] = useState(!!(event as any)?.requires_approval)
  // Draws (docs/specs/draws-and-bonus-entries.md): how guests on the list are
  // chosen. 'draw' = random draw with bonus entries and a confirmation window.
  const [selectionMode, setSelectionMode] = useState<'host' | 'draw'>(
    (event as any)?.selection_mode === 'draw' ? 'draw' : 'host'
  )
  const [drawClosesAt, setDrawClosesAt] = useState<string>(() =>
    isoToLocalInput((event as any)?.draw_closes_at || null, initialZone)
  )
  const [drawHours, setDrawHours] = useState<number>(() =>
    (event as any)?.draw_confirm_hours ? drawConfirmHours(event as any) : DRAW_CONFIRM_HOURS_DEFAULT
  )
  const [drawShowCount, setDrawShowCount] = useState<boolean>((event as any)?.draw_show_count !== false)
  // Family registration (lib/events/family): one person registers up to N
  // people (themselves included), each with their own ticket. Free events only.
  const [familyOn, setFamilyOn] = useState<boolean>((event as any)?.family_registration === true)
  const [familySize, setFamilySize] = useState<number>(() => familyMax({ family_registration: true, family_max: (event as any)?.family_max }))
  // Named plus-ones a guest may bring: 0 (off) to 3. The effective number is
  // capped by the per-person free-ticket limit (allowedPlusOnes).
  const [plusOnesMax, setPlusOnesMax] = useState<number>(() => {
    const n = Math.floor(Number((event as any)?.plus_ones_max ?? 0))
    return Number.isFinite(n) && n > 0 ? Math.min(n, PLUS_ONES_SETTING_MAX) : 0
  })
  // "Part of Vertières?": offered only while the start date sits in or near a
  // national day's window (lib/nationalDays). Saved as `national_day`, the
  // day's eventTag, which the Home banners and rails read.
  const [nationalDayOn, setNationalDayOn] = useState(!!event?.national_day)
  // The occasion it belongs to (lib/occasions), or null. Saved as `occasion`;
  // the occasion pages and Home's occasion row read it.
  const [occasion, setOccasion] = useState<OccasionKey | null>(() =>
    event ? parseOccasion(event.occasion) : ideaSeed?.occasion ?? factSeed?.occasion ?? parseOccasion(initialOccasion)
  )

  // WHO PAYS THE SERVICE FEE for this event. The default follows the country
  // (Haiti absorbs it into the organizer's proceeds, US/CA/FR adds it on top),
  // and this toggle overrides that default for this event alone — so a Haitian
  // organizer selling to the diaspora can pass it on, and a US organizer running
  // a community night can absorb it.
  const [passFeesToBuyer, setPassFeesToBuyer] = useState(
    incidenceForEvent({ country, fee_incidence: event?.fee_incidence }) === 'buyer'
  )
  // The refund policy (lib/tickets/refundPolicy.ts; default: full until 24h
  // before) and the event-wide capacity across ticket types.
  // An event without a policy starts on "No refunds" and is only given one when
  // the organizer touches the picker: nobody is silently opted into refunds.
  const storedRefundPolicy = refundPolicySnapshot((event as any)?.refund_policy)
  const [refundDraft, setRefundDraftState] = useState<RefundPolicyDraft>(() =>
    draftFromPolicy(normalizeRefundPolicy((event as any)?.refund_policy))
  )
  const [refundTouched, setRefundTouched] = useState(false)
  const setRefundDraft = (d: RefundPolicyDraft) => {
    setRefundTouched(true)
    setRefundDraftState(d)
  }
  const [capacityTotalInput, setCapacityTotalInput] = useState<string>(() => {
    const n = capacityTotalOf(event as any)
    return n ? String(n) : ''
  })
  const ticketsSoldSoFar = Math.max(0, Number((event as any)?.tickets_sold) || 0)
  const refundPolicyCheck = policyFromDraft(refundDraft)
  const capacityTotalCheck = validateCapacityTotal(capacityTotalInput, ticketsSoldSoFar)

  /**
   * Switching country on a NEW event re-derives everything the country
   * decides: the currency (a stale HTG never carries over to a US event), the
   * default fee incidence (Haiti absorbs, US/CA/FR pass on — the organizer can
   * still flip it), and the city when it is still some country's untouched
   * default. Not offered in edit mode.
   */
  const changeCountry = (next: string) => {
    if (isEdit || next === country) return
    setCountry(next)
    setCurrency((cur) => currencyAfterCountryChange(next, cur))
    setPassFeesToBuyer(defaultPassFeesToBuyer(next))
    setCity((c) => (isDefaultCity(c) ? defaultCityForCountry(next) : c))
  }

  // Style
  const [spotifyUrl, setSpotifyUrl] = useState(event?.spotify_url || '')
  // Optional promo video link (default '').
  const [videoUrl, setVideoUrl] = useState(event?.video_url || '')
  // "Describe the flyer": what a screen reader says for the poster
  // (lib/posterAlt.ts). Optional; empty means one is built from the facts.
  const [posterAlt, setPosterAlt] = useState<string>(typeof event?.poster_alt === 'string' ? event.poster_alt : '')
  // Poster-theme override ('' = Auto), no longer editable here — the swatch row
  // was removed (see below). It is still READ and written back so a theme the
  // organizer chose in the mobile composer, where the picker works, survives an
  // unrelated edit made on the web. Dropping it from the payload would erase it,
  // which is the exact failure this file has already shipped twice.
  const [themeKey, setThemeKey] = useState<string>(event?.theme_key || '')
  const [accentColor, setAccentColor] = useState(event?.accent_color || '#14B8A6')

  /* ------------------------------------------------------------------------
   * The accent follows the poster.
   *
   * usePosterAccent extracts the flyer's dominant colour client-side (same
   * hook the poster cards already use for their glow) and returns an "r,g,b"
   * triple. Converted to hex here because `accent_color` has always been
   * stored as hex, and anything already reading that field keeps working.
   * ---------------------------------------------------------------------- */
  const posterAccentRgb = usePosterAccent(bannerUrl || undefined)
  useEffect(() => {
    if (!bannerUrl) return
    if (posterAccentRgb === POSTER_ACCENT_FALLBACK) return
    const hex =
      '#' +
      posterAccentRgb
        .split(',')
        .map((n) => Math.max(0, Math.min(255, parseInt(n.trim(), 10) || 0)).toString(16).padStart(2, '0'))
        .join('')
        .toUpperCase()
    if (hex.length === 7) setAccentColor(hex)
  }, [posterAccentRgb, bannerUrl])

  // Edit-only: published state (toggled via the publish control)
  const [isPublished, setIsPublished] = useState(!!event?.is_published)
  const [publishing, setPublishing] = useState(false)

  // A restored draft gets a visible escape hatch (see the Start fresh button).
  const [draftRestored, setDraftRestored] = useState(false)

  // ── Guest draft: restore ──────────────────────────────────────────────
  // Create mode only. Runs in an effect (not initializers) so SSR and the
  // first client render agree, then the draft lands in one pass. The same
  // restore serves both /create (guest returning) and /organizer/events/new
  // (fresh organizer arriving from the sign-up trip).
  useEffect(() => {
    if (isEdit) return
    // Opened from an occasion page's idea or poster: that start wins over an
    // older unsaved draft.
    if (ideaSeed || holidaySeed) return
    let d: any = null
    try {
      d = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null')
    } catch {
      /* unreadable draft — start clean */
    }
    if (!d || typeof d !== 'object' || (!d.title && !d.banner_image_url)) return
    // Stale drafts expire (shared devices, abandoned tabs) — matches the
    // guest-upload TTL, so a restored draft's poster is still alive.
    if (typeof d.saved_at === 'number' && Date.now() - d.saved_at > 7 * 24 * 3600 * 1000) {
      try {
        localStorage.removeItem(DRAFT_KEY)
      } catch {}
      return
    }
    const dz = storedEventZone(d)
    const s0 = splitISO(d.start_datetime, dz)
    const e0 = splitISO(d.end_datetime, dz)
    if (d.pay_at_door === true) setSellMode('door')
    else if (isRsvpEvent(d)) setSellMode('rsvp')
    setTitle(d.title || '')
    if (d.summary) {
      setSummary(d.summary)
      setShowSummary(true)
    }
    if (d.banner_image_url) setBannerUrl(d.banner_image_url)
    if (d.banner_image_url && d.banner_original_url) {
      setPosterOriginal({ for: d.banner_image_url, url: d.banner_original_url, crop: d.banner_crop || null })
    }
    if (d.poster_template && typeof d.poster_template.template === 'string') setPosterSpec(d.poster_template)
    if (s0.date) setStartDate(s0.date)
    if (s0.time) setStartTime(s0.time)
    if (e0.date) setEndDate(e0.date)
    if (e0.time) setEndTime(e0.time)
    if (d.description && d.description !== d.summary) {
      setDescription(d.description)
      setShowDescription(true)
    }
    if (d.address) setAddress(d.address)
    if (d.venue_name) setVenueName(d.venue_name)
    if (d.category) setCategory(d.category)
    if (d.is_online) setIsOnline(true)
    // Country before city/currency: both are read against it. A draft from
    // before the country picker has no country and keeps the starting one.
    const draftCountry = d.country ? pickDefaultComposerCountry(d.country) : country
    if (d.country) setCountry(draftCountry)
    if (d.city) setCity(d.city)
    else if (d.country) setCity(defaultCityForCountry(draftCountry))
    if (d.currency) setCurrency(normalizeEventCurrencyForCountry(draftCountry, d.currency))
    else if (d.country) setCurrency(defaultComposerCurrency(draftCountry))
    if (Array.isArray(d.tiers) && d.tiers.length > 0) {
      setTiers(
        d.tiers.map((t: any) => {
          // The draft stores the SAVE shape (see snapshotDraft), so every new
          // per-tier field has to be read back here or it vanishes through
          // sign-up — the single easiest thing to lose in this file.
          const unlimited = !!t.unlimited || Number(t.quantity ?? 0) >= UNLIMITED_QTY
          return {
            id: makeId(),
            name: t.name || '',
            price: tierEditorPrice(t),
            qty: unlimited ? '' : String(t.quantity ?? 100),
            salesStart: isoToLocalInput(t.sales_start, initialZone),
            salesEnd: isoToLocalInput(t.sales_end, initialZone),
            validFrom: isoToLocalInput(t.valid_from, initialZone),
            validUntil: isoToLocalInput(t.valid_until, initialZone),
            description: String(t.description ?? '') || '',
            free: Number(tierEditorPrice(t)) === 0,
            unlimited,
            maxPerOrder: Number(t.max_per_order ?? 0) > 0 ? String(t.max_per_order) : '',
            hidden: t.is_active === false,
            waitlist: t.enable_waitlist ?? !!d.enable_waitlist,
          }
        })
      )
    }
    if (Array.isArray(d.guestlist) && d.guestlist.length > 0) {
      // Reads the same shape `buildEventData` writes, via the same reader the
      // edit path uses — so a photo, link, bio or set time typed while signed
      // out survives sign-up instead of quietly vanishing at the door.
      setGuests(d.guestlist.map(lineupEntryFromRecord).filter((g: LineupEntry) => g.name))
    }
    if (d.guestlist_visibility || d.show_guestlist === false)
      setGuestlistVisibility(guestlistVisibilityFrom(d))
    if (d.show_on_explore === false) setShowOnExplore(false)
    if (d.show_going_count === true) setShowGoingCount(true)
    // The access CODE is never persisted (secret) — restoring the flag makes
    // accessCodeInvalid demand a fresh code before create, instead of silently
    // creating a public event the guest believed was protected.
    if (d.is_password_protected) setPasswordProtected(true)
    if (d.requires_approval) setRequiresApproval(true)
    if (d.selection_mode === 'draw') setSelectionMode('draw')
    if (d.draw_closes_at) setDrawClosesAt(isoToLocalInput(d.draw_closes_at, storedEventZone(d)))
    if (d.draw_confirm_hours) setDrawHours(drawConfirmHours(d))
    if (d.draw_show_count === false) setDrawShowCount(false)
    if (Number(d.plus_ones_max) > 0) setPlusOnesMax(Math.min(Math.floor(Number(d.plus_ones_max)), PLUS_ONES_SETTING_MAX))
    if (d.national_day) setNationalDayOn(true)
    if (parseOccasion(d.occasion)) setOccasion(parseOccasion(d.occasion))
    setVenueDetails(venueDetailsOf(d))
    setEventLanguages(cleanEventLanguages(d.languages))
    if (d.fee_incidence) setPassFeesToBuyer(d.fee_incidence === 'buyer')
    // `enable_waitlist` is now per tier; the event-level value in an older
    // draft is picked up as each tier's fallback in the tier mapping above.
    if (d.spotify_url) setSpotifyUrl(d.spotify_url)
    if (d.video_url) setVideoUrl(d.video_url)
    if (typeof d.poster_alt === 'string') setPosterAlt(d.poster_alt)
    if (d.theme_key) setThemeKey(d.theme_key)
    if (d.accent_color) setAccentColor(d.accent_color)
    // The recurrence plan survives the round trip too (create-only controls).
    if (d.recurrence && d.recurrence !== 'none') {
      setRecurrence(d.recurrence)
      if (d.recurrence_mode === 'until') setRecurrenceMode('until')
      if (Number(d.recurrence_count) >= 2) setRecurrenceCount(Number(d.recurrence_count))
      if (d.recurrence_end_date) setRecurrenceEndDate(d.recurrence_end_date)
    }
    setDraftRestored(true)
    if (!guest) {
      showToast({
        type: 'success',
        title: t('composer.toasts.welcomeTitle', { defaultValue: 'Welcome back' }),
        message: t('composer.toasts.welcomeMsg', {
          defaultValue: 'We kept your event draft. Review it and hit Create.',
        }),
        duration: 4500,
      })
    }
    // Restore is a one-time mount concern by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── Fill from flyer ──────────────────────────────────────────────────
  // Reads the uploaded flyer on the server (POST /api/flyers/read: Tesseract
  // + rules for English, French and Kreyòl, no AI) and fills what is still
  // empty. Nothing is saved or published from a read; the note under the
  // flyer says what was filled and what to double-check.
  const [flyerReading, setFlyerReading] = useState(false)
  const [flyerNote, setFlyerNote] = useState<
    { filled: string[]; check: string[]; personal: string[]; currency?: string } | { error: string } | null
  >(null)
  const readFlyer = async () => {
    if (!bannerUrl || flyerReading) return
    setFlyerReading(true)
    setFlyerNote(null)
    try {
      const res = await fetch('/api/flyers/read', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: bannerUrl }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok || !body?.read) {
        setFlyerNote({ error: res.status === 429 ? 'limited' : 'error' })
        return
      }
      const r = body.read as FlyerRead
      const filled: string[] = []
      const fill = (field: string, empty: boolean, apply: () => void) => {
        if (!empty) return
        apply()
        filled.push(field)
      }
      if (r.title) fill('title', !title.trim(), () => setTitle(r.title!))
      if (r.description)
        fill('description', !description.trim() && !summary.trim(), () => {
          setDescription(r.description!)
          setShowDescription(true)
        })
      if (r.date)
        fill('date', !startDate, () => {
          setStartDate(r.date!)
          if (!endDate) setEndDate(r.date!)
        })
      if (r.start_time) fill('start_time', !startTime, () => setStartTime(r.start_time!))
      if (r.end_time)
        fill('end_time', !endTime, () => {
          setEndTime(r.end_time!)
          // "9PM - 3AM": the end is the next morning.
          const day = r.date || startDate
          if (day && r.start_time && r.end_time! <= r.start_time) {
            const d = new Date(`${day}T12:00:00`)
            d.setDate(d.getDate() + 1)
            setEndDate(`${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`)
          } else if (day) setEndDate(day)
        })
      // The read moves an online draft back in person when it names a place.
      let onlineAfterRead = isOnline
      if (r.venue_name || r.address || r.city) {
        if (isOnline && !venueName.trim() && !address.trim()) {
          setIsOnline(false)
          onlineAfterRead = false
        }
        if (r.venue_name) fill('venue_name', !venueName.trim(), () => setVenueName(r.venue_name!))
        if (r.address) fill('address', !address.trim(), () => setAddress(r.address!))
        if (r.city) fill('city', !city.trim() || isDefaultCity(city), () => setCity(r.city!))
      }
      // The price goes on the one ticket type, while it is still the untouched
      // default, and only in a currency this event can sell in.
      let currencyNote: string | undefined
      const single = tiers.length === 1 ? tiers[0] : null
      const untouched = !!single && !single.docId && (single.name === 'General Admission' || !single.name.trim())
      if (r.price_type === 'free' && untouched && sellMode === 'tickets') {
        fill('price', true, () => updateTier(single!.id, { free: true, price: '0' }))
      } else if (r.price_type === 'paid' && r.price && untouched && sellMode === 'tickets') {
        if (r.currency && (allowedCurrencies as string[]).includes(r.currency)) {
          fill('price', true, () => {
            setCurrency(r.currency as EventCurrency)
            updateTier(single!.id, { free: false, price: String(r.price) })
          })
        } else if (r.currency) currencyNote = r.currency
      }
      if (r.age_policy) fill('age_policy', !venueDetails.age_policy, () => patchVenueDetails({ age_policy: r.age_policy }))
      if (r.dress_code) fill('dress_code', !venueDetails.dress_code, () => patchVenueDetails({ dress_code: r.dress_code }))
      // Venue facts the flyer prints are added to what is ticked, never taken
      // away; an online event has no venue to describe.
      const foundAmenities = amenityKeysOf(r.amenities || []).filter((k) => !venueDetails.amenities.includes(k))
      if (foundAmenities.length && !onlineAfterRead)
        fill('amenities', true, () =>
          setVenueDetails((d) => ({ ...d, amenities: amenityKeysOf([...d.amenities, ...foundAmenities]) }))
        )
      setFlyerNote({
        filled,
        check: r.uncertain.filter((f) => filled.includes(f)),
        personal: r.personal_details,
        currency: currencyNote,
      })
    } catch {
      setFlyerNote({ error: 'error' })
    } finally {
      setFlyerReading(false)
    }
  }
  const flyerFieldList = (fields: string[]) =>
    fields.map((f) => t(`composer.flyerRead.fields.${f}`, { defaultValue: f })).join(', ')

  // ── Region payout-profile nudge (tester feedback, 2026-08-12/29) ──
  // An event's country decides WHICH payout profile pays out: Haiti profile
  // (MonCash/bank, verified by Tikèm) vs the Stripe profile (US·CA·FR events).
  // Say so here, while the organizer is still composing, instead of only
  // erroring at publish. Advisory only — the publish route stays the gate.
  const [payoutProfileGap, setPayoutProfileGap] = useState<null | 'haiti' | 'stripe_connect'>(null)
  useEffect(() => {
    if (isDemoMode()) return
    if (guest) return // no organizer yet, nothing to nudge about
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch('/api/organizer/payout-config-summary')
        if (!res.ok) return
        const data = await res.json()
        if (cancelled || !data?.profiles) return
        const needsStripe = publishRequiresServerGate(country)
        if (needsStripe && !data.profiles.stripeConnect?.configured) {
          setPayoutProfileGap('stripe_connect')
        } else if (!needsStripe && !data.profiles.haiti?.configured) {
          setPayoutProfileGap('haiti')
        } else {
          setPayoutProfileGap(null)
        }
      } catch {
        // Nudge only — no summary, no notice.
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [country])

  // Edit-only: when this event belongs to a recurring series, the organizer can
  // opt to apply the shared field edits to every sibling (each keeps its own
  // start/end datetimes and series_id).
  const seriesId: string | undefined = isEdit ? event?.series_id : undefined
  const [applyToSeries, setApplyToSeries] = useState(false)

  const [attempted, setAttempted] = useState(false)
  const [saving, setSaving] = useState(false)
  // A new flyer still uploading: saving now would write the OLD flyer URL.
  const [flyerUploading, setFlyerUploading] = useState(false)

  // The event's zone: by its place (the organizer's saved default zone at the
  // default place on create; the stored zone while an edited event stays in
  // the same city, except the blanket Port-au-Prince older app builds stamped
  // everywhere). The dates live in state as wall-clock strings, so moving the
  // venue to another zone keeps 7:00 PM at 7:00 PM local to the new venue.
  const eventTz = (() => {
    const derived = timezoneForEvent(country, isOnline ? '' : city)
    if (!isEdit) {
      const atDefaultPlace =
        country === seedCountry &&
        (isOnline || !city.trim() || !defaultCity || city.trim().toLowerCase() === defaultCity.trim().toLowerCase())
      return seed.timezone && atDefaultPlace && isValidZone(seed.timezone) ? seed.timezone : derived
    }
    const stored = typeof event?.timezone === 'string' ? event.timezone : ''
    const sameCity =
      city.trim().toLowerCase() === String(event?.city || '').trim().toLowerCase() && !!event?.is_online === isOnline
    const blanketHaiti = stored === 'America/Port-au-Prince' && country !== 'HT'
    return stored && isValidZone(stored) && sameCity && !blanketHaiti ? stored : derived
  })()

  // Never throws: a malformed time must not take the whole composer down.
  const composeISO = (d: string, t: string) => {
    if (!d) return null
    // In the event's zone (the venue's wall clock), not the device's.
    if (isValidZone(eventTz)) return zonedPartsToIso(d, t || '00:00', eventTz)
    const parsed = new Date(`${d}T${t || '00:00'}`)
    return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
  }

  // The start moved: the end follows (start + 2h for a new end, the same
  // length for one already set), and its day never falls before the start's
  // (lib/events/dateTimeDefaults).
  const changeStart = (d: string, tm: string) => {
    const prev = startTime ? fromLocalParts(startDate, startTime) : null
    setStartDate(d)
    setStartTime(tm)
    const next = tm ? fromLocalParts(d, tm) : null
    if (!next) {
      if (d && (!endDate || endDate < d)) setEndDate(d)
      return
    }
    const end = endTime ? fromLocalParts(endDate, endTime) : null
    const e = toLocalParts(nextEndOnStartChange(prev, next, end))
    setEndDate(e.date)
    setEndTime(e.time)
  }

  // Validation
  const startISOv = composeISO(startDate, startTime)
  const endISOv = composeISO(endDate, endTime)
  const endBeforeStart = !!(
    startISOv &&
    endISOv &&
    new Date(endISOv).getTime() <= new Date(startISOv).getTime()
  )
  const needsLocation = !isOnline && !venueName.trim() && !address.trim() && !city.trim()

  /**
   * The end is REQUIRED now (owner call, 2026-09-03).
   *
   * It was optional, and the result was that 25 of 27 events in production
   * carried no `end_datetime` at all — so the public event page had no end to
   * show, every reader was left guessing when the night finished, and the
   * "Date & time" section could only ever print half a fact.
   *
   * `endMissing` is deliberately separate from `endBeforeStart`: they are
   * different mistakes and deserve different sentences. Missing also covers a
   * date with no time, since a bare date would compose to midnight and quietly
   * mean "ends as it begins".
   */
  const endMissing = !endDate || !endTime
  const titleInvalid = attempted && title.trim().length < 3
  const startInvalid = attempted && !startDate
  const eligibleNationalDay = nationalDayForEventDate(startDate || null)
  const nationalDayLabel = eligibleNationalDay ? nationalDayName(eligibleNationalDay, (i18n.language || 'en').slice(0, 2)) : ''
  const endInvalid = attempted && (endMissing || endBeforeStart)
  const locationInvalid = attempted && needsLocation

  // Per-tier sale window: when BOTH bounds are set, end must be after start.
  const saleWindowInvalid = (t: TicketTier): boolean => {
    if (!t.salesStart || !t.salesEnd) return false
    const s = new Date(t.salesStart).getTime()
    const e = new Date(t.salesEnd).getTime()
    return Number.isFinite(s) && Number.isFinite(e) && e <= s
  }
  const anySaleWindowInvalid = hasTierRows && tiers.some(saleWindowInvalid)

  // "Free" and "not filled in" must never be the same thing: `Number('') || 0`
  // is 0, so a blank price field would silently save the tier as a FREE tier and
  // give the ticket away. Require an explicit value (0 is allowed, and is how the
  // organizer says "free"); reject blank and negative.
  const tierPriceUnset = (t: TicketTier): boolean => {
    const raw = String(t.price ?? '').trim()
    if (raw === '') return true
    const n = Number(raw)
    return !Number.isFinite(n) || n < 0
  }
  const anyTierPriceUnset = hasTierRows && tiers.some(tierPriceUnset)

  // US/CA: a paid tier costs at least 2.00; FR: at least 1.00 EUR — so an
  // absorbed fixed fee can never exceed the price (lib/min-paid-price.ts).
  // Free (0) stays allowed; Haiti has no minimum.
  const minPaidPrice = minPaidPriceFor(country)
  const anyTierBelowMinPrice =
    sellMode === 'tickets' && tiers.some((t) => isBelowMinPaidPrice(t.price, country))

  // Per-tier entry (validity) window: when BOTH bounds are set, valid_until
  // must be after valid_from.
  const validityWindowInvalid = (t: TicketTier): boolean => {
    if (!t.validFrom || !t.validUntil) return false
    const s = new Date(t.validFrom).getTime()
    const e = new Date(t.validUntil).getTime()
    return Number.isFinite(s) && Number.isFinite(e) && e <= s
  }
  const anyValidityWindowInvalid = hasTierRows && tiers.some(validityWindowInvalid)

  // A tier can't hold fewer tickets than it has already sold — checkout reads
  // `total_quantity - sold_quantity`, so a lower cap would just mean "sold out"
  // with tickets out in the world beyond it.
  const qtyBelowSold = (t: TicketTier): boolean =>
    isQuantityBelowSold(Number(t.qty) || 0, t.soldQuantity || 0, !!t.unlimited)
  const anyQtyBelowSold = hasTierRows && tiers.some(qtyBelowSold)

  // Access code: required (min 6) when enabling protection on CREATE; on edit a
  // blank code keeps the existing hash, but a typed code must still be >= 6.
  const trimmedCode = accessCode.trim()
  // A blank code keeps the stored hash only when the event was ALREADY
  // protected: switching the gate on in an edit with no code left an event no
  // one could ever unlock (accessCodeMatches refuses when no hash is stored).
  const hasStoredCode = isEdit && !!event?.is_password_protected
  const accessCodeInvalid =
    passwordProtected &&
    ((!hasStoredCode && trimmedCode.length < 6) || (trimmedCode.length > 0 && trimmedCode.length < 6))

  // The organizer's own UTC offset, shown beside the date fields so "8pm" is
  // unambiguous. Only the browser knows it — the server renders in its own zone
  // (UTC on Vercel) — so this is rendered AFTER mount and the server emits
  // nothing. suppressHydrationWarning would be the wrong tool here: it silences
  // the mismatch by keeping the SERVER's text, which left every organizer
  // outside UTC reading "GMT+0" beside their own local times. A wrong timezone
  // on a date field is worse than a console warning.
  // The event's zone, named ("Eastern Time"), beside the date fields: the times
  // are the venue's wall clock, whatever zone the organizer's device is in.
  const tzLabel = zoneLabel(eventTz, (i18n?.language || 'en').slice(0, 2))

  const ticketsPaid = sellMode === 'tickets' && tiers.some((t) => Number(t.price) > 0)
  // Add-ons are paid items: an event selling them follows every paid gate
  // (payout setup, the publish gate), even when its tickets are free.
  const addOnsAllowed = sellMode === 'tickets' && isPaidAllowed(country)
  // An add-on may be limited to a ticket row not saved yet (its local id):
  // saved rows map to their doc ids now, new ones after the tiers are written
  // (remapAddOnTiers below). The stored shape never changes.
  const savedTierDocIds = tiers.map((tr) => tr.docId).filter(Boolean) as string[]
  const tierIdMap = Object.fromEntries(tiers.filter((tr) => tr.docId).map((tr) => [tr.id, tr.docId as string]))
  const savedAddOns = addOnsAllowed ? addOnsFromDrafts(addOnDrafts, savedTierDocIds, tierIdMap, eventTz) : []
  const addOnDraftProblem = addOnsAllowed && addOnDrafts.some((d) => draftProblem(d) !== null)
  const isPaid = ticketsPaid || savedAddOns.length > 0
  // Approval is for free events only: a paid tier switches it off.
  useEffect(() => {
    if (isPaid && requiresApproval) setRequiresApproval(false)
  }, [isPaid, requiresApproval])
  const effectivePlusOnes = allowedPlusOnes(plusOnesMax)
  // Family registration replaces plus-ones while it is on (free events only).
  const familyActive = familyOn && !isPaid && sellMode !== 'door'

  // A worked example on the organizer's own cheapest paid ticket, so the toggle
  // is a number rather than a policy statement. Uses the same pricing function
  // the buyer's checkout does (exactly the platform rate, no per-ticket cap).
  const feeExample = (() => {
    const paidPrices = tiers.map((t) => Number(t.price) || 0).filter((p) => p > 0)
    if (!paidPrices.length) return ''
    const price = Math.min(...paidPrices)
    const pricing = priceOrder(
      price,
      { country, currency, fee_incidence: passFeesToBuyer ? 'buyer' : 'organizer' },
      { quantity: 1, currency }
    )
    const money = (amount: number) => `${amount.toLocaleString()} ${currency}`
    return passFeesToBuyer
      ? t('composer.fee.example', {
          defaultValue: 'A {{price}} ticket: the buyer pays {{total}} and you receive {{net}}.',
          price: money(price),
          total: money(pricing.total),
          net: money(price),
        })
      : t('composer.fee.example', {
          defaultValue: 'A {{price}} ticket: the buyer pays {{total}} and you receive {{net}}.',
          price: money(price),
          total: money(price),
          net: money(fromCents(pricing.cents.organizerNet)),
        })
  })()

  /* ------------------------------------------------------------------------
   * Paid publishing — ask the server, don't re-decide it here.
   *
   * Haiti is "publish now, verify before withdrawing": the server lets an
   * unverified organizer publish a paid event (withdrawals enforce KYC), so the
   * editor must too. It used to disable Publish for ANY unverified paid event,
   * which blocked exactly the Haiti organizers the policy was written for.
   *
   * US/CA/FR need identity verification AND a Stripe account that can take a
   * charge. Only the server can see charges_enabled, so the editor asks the
   * same gate the publish route runs (/api/organizer/publish-eligibility) and
   * shows which step is missing. A pending or failed check never blocks — the
   * publish route stays the real gate and answers with its own message.
   * ---------------------------------------------------------------------- */
  const [eligibility, setEligibility] = useState<PublishEligibility | null>(null)
  // Every non-Haiti country is asked (DO answers "coming soon"); Haiti has no
  // publish-time gate to ask about.
  const checksPaidGate = isPaid && !guest && country !== 'HT'
  useEffect(() => {
    setEligibility(null)
    if (!checksPaidGate || isDemoMode()) return
    let cancelled = false
    ;(async () => {
      try {
        const res = await fetch(`/api/organizer/publish-eligibility?country=${encodeURIComponent(country)}`)
        if (!res.ok) return
        const data = (await res.json()) as PublishEligibility
        if (!cancelled) setEligibility(data)
      } catch {
        // Advisory only — the publish route still decides.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [checksPaidGate, country])
  const paidPublishingBlocked = editorBlocksPaidPublish({ country, isPaid, verdict: eligibility })
  const missingStep = paidPublishingBlocked ? missingPublishStep(eligibility) : null
  // Haiti, paid, not yet verified: publishing is allowed — say what is still owed.
  const haitiVerifyNote = isPaid && !isVerified && !guest && country === 'HT'

  // Build the shared event payload from the current form state.
  const buildEventData = () => {
    const isRsvp = sellMode === 'rsvp'
    const isDoor = sellMode === 'door'
    const cleanTiers = tiers.map((t) => ({
      name: t.name.trim() || 'General Admission',
      // Pay at the door: the typed amount is the door price and the tier costs
      // 0 online, so no paid gate or checkout ever treats it as paid.
      ...doorTierSaveFields(sellMode, Number(t.price) || 0),
      // An unlimited tier stores the sentinel quantity so every existing
      // "stock left?" reader keeps working untouched (see UNLIMITED_QTY).
      quantity: t.unlimited ? UNLIMITED_QTY : Number(t.qty) || 0,
      unlimited: !!t.unlimited,
      // Per-tier blurb (mobile collects it and the column has always existed —
      // web used to hard-write null here and throw the text away).
      description: t.description?.trim() || null,
      // Hidden tiers stay sellable by link/WhatsApp but never render in the
      // public selector: `is_active` is already honoured by the selector and by
      // all three payment-initiation routes.
      is_active: !t.hidden,
      /** Max of THIS tier a single order may contain (null = no per-tier cap). */
      max_per_order: Number(t.maxPerOrder) > 0 ? Math.floor(Number(t.maxPerOrder)) : null,
      /** Per-tier waitlist — VIP can sell out while GA hasn't. */
      enable_waitlist: !!t.waitlist,
      // Per-tier sale window as ISO strings (or null). Matches mobile's format so
      // the web purchase routes and selector enforce/display identical bounds.
      sales_start: localInputToISO(t.salesStart, eventTz),
      sales_end: localInputToISO(t.salesEnd, eventTz),
      // Per-tier ENTRY (validity) window as ISO strings (or null) — when the
      // ticket admits the holder. Empty = admits anytime. Mobile contract.
      valid_from: localInputToISO(t.validFrom, eventTz),
      valid_until: localInputToISO(t.validUntil, eventTz),
    }))
    const firstTier = cleanTiers[0] || { name: 'General Admission', price: 0, quantity: 0 }
    const totalQty = cleanTiers.reduce((sum, t) => sum + t.quantity, 0)
    // Persisted snake_case, matching every other field on the event doc. This
    // is also the shape the guest draft snapshots (snapshotDraft spreads
    // `data`), so anything dropped here is lost through the sign-up round trip
    // as well as on the next edit — `guestFromRecord` reads it back.
    const cleanGuests = guests.map(lineupEntryToRecord)
    const data: Record<string, any> = {
      // Edit never moves an event between orgs; create files it under the acting org.
      organizer_id: isEdit ? String(event?.organizer_id || userId) : userId,
      title: title.trim(),
      description: description.trim() || summary.trim(),
      summary: summary.trim(),
      category,
      venue_name: isOnline ? '' : venueName.trim(),
      // The chosen country (edit mode: withStoredMoneyFields swaps the stored
      // one back in before the write, so an edit never relabels an event).
      country,
      city: isOnline ? '' : city.trim() || defaultCityForCountry(country),
      // The web has no commune field: keep the one the app stored while the
      // city is unchanged, rather than erasing it on every web edit.
      commune:
        !isOnline && isEdit && city.trim() === String(event?.city || '').trim()
          ? String(event?.commune || '')
          : '',
      address: isOnline ? '' : address.trim(),
      start_datetime: composeISO(startDate, startTime),
      end_datetime: composeISO(endDate, endTime),
      // `ticket_price` is a "from"/display figure only. It is 0 for any event
      // carrying a free tier, so it can NOT answer "is this event free" once free
      // and paid tiers coexist — `has_paid_tiers` is the authoritative signal for
      // every reader (see mobile/lib/ticketPricing.ts).
      // The LOWEST tier price (what mobile writes): the first tier's price
      // printed "from 50" on an event whose second tier costs 10.
      ticket_price: isRsvp || cleanTiers.length === 0 ? 0 : Math.min(...cleanTiers.map((t) => t.price)),
      has_paid_tiers: !isRsvp && cleanTiers.some((t) => Number(t.price || 0) > 0),
      total_tickets: isRsvp ? 0 : totalQty,
      // The sales gate reads max_tickets ?? capacity ?? total_tickets, and the
      // app writes `capacity`: without it here, an event made on the phone and
      // then given more tickets on the web stayed capped at the old total.
      capacity: isRsvp ? 0 : totalQty,
      total_capacity: isRsvp ? 0 : totalQty,
      ticket_name: isRsvp ? 'RSVP' : firstTier.name,
      // The flag mobile reads (and lib/ticketPricing's free-event check).
      is_rsvp: isRsvp,
      // Pay at the door (lib/tickets/pay-at-door): reserve free, pay on arrival.
      pay_at_door: isDoor,
      // The lowest door price, so cards can say "HTG 500 at the door" without the tiers.
      door_price_from: isDoor ? lowestDoorPrice(cleanTiers) : null,
      guestlist: cleanGuests,
      currency: normalizeEventCurrencyForCountry(country, currency),
      banner_image_url: bannerUrl || null,
      poster_template: posterSpec || null,
      // What "Adjust" re-frames from (firestore.rules: posterOriginalOk).
      ...pairedOriginal(bannerUrl, posterOriginal, !!posterSpec),
      poster_alt: cleanPosterAlt(posterAlt) || null,
      is_online: isOnline,
      // Recurrence is create-only: on edit preserve the stored flag; on create it
      // reflects the chosen cadence (per-occurrence metadata is stamped below).
      is_recurring: isEdit ? !!event?.is_recurring : recurrence !== 'none',
      // Waitlists are PER TIER now. The event-level flag is still written — as
      // "any tier has one" — so nothing that already reads it (mobile, older
      // events) is orphaned by the change in granularity.
      enable_waitlist: cleanTiers.some((t) => t.enable_waitlist),
      guestlist_visibility: guestlistVisibility,
      // Written alongside, deliberately: mobile and older readers still key off
      // the boolean, and a rollback then degrades to hidden-vs-shown rather
      // than to "everyone's faces are public".
      show_guestlist: showGuestlistFor(guestlistVisibility),
      show_on_explore: showOnExplore,
      show_going_count: guestlistVisibility !== 'hidden' && showGoingCount,
      is_password_protected: passwordProtected,
      // Approval lists: never on an event with a paid tier (rules refuse it too).
      requires_approval:
        requiresApproval && !(!isRsvp && cleanTiers.some((t) => Number(t.price || 0) > 0)),
      plus_ones_max: plusOnesMax,
      // Draws: only meaningful with approval on; written either way so turning
      // approval off and on again keeps the host's choices.
      selection_mode: selectionMode,
      draw_closes_at: selectionMode === 'draw' ? localInputToISO(drawClosesAt, eventTz) : null,
      draw_confirm_hours: drawHours,
      draw_show_count: drawShowCount,
      ...venueDetailsFields(venueDetails, isOnline),
      // The language(s) it is held in, cleaned again here and shape-checked in firestore.rules.
      languages: cleanEventLanguages(eventLanguages),
      // Family registration (lib/events/family): free events only (not paid,
      // not pay at the door). One person registers up to family_max people.
      family_registration: familyOn && !isDoor && !cleanTiers.some((t) => Number(t.price || 0) > 0),
      family_max: familySize,
      // The national day it is tagged for, or null when the toggle is off or
      // the date moved out of every window.
      national_day: nationalDayOn && eligibleNationalDay ? eligibleNationalDay.eventTag : null,
      // The occasion (lib/occasions), allow-listed again here and in firestore.rules.
      occasion: parseOccasion(occasion),
      // Stamped on the event so checkout, the ticket record and the earnings
      // ledger all read the same answer. Free events carry it harmlessly.
      fee_incidence: passFeesToBuyer ? 'buyer' : 'organizer',
      // Refund terms for tickets sold from now on (each ticket keeps the policy
      // it was sold under) and the event-wide cap; firestore.rules check both.
      refund_policy:
        refundTouched && refundPolicyCheck.ok ? refundPolicyCheck.policy : storedRefundPolicy,
      capacity_total: capacityTotalCheck.ok ? capacityTotalCheck.value : capacityTotalOf(event as any),
      // Add-ons ride on the event doc; firestore.rules require the flag with them.
      add_ons: savedAddOns,
      add_ons_enabled: savedAddOns.length > 0,
      // Registration questions ride on the event doc (answers never do).
      registration_questions: normalizeQuestions(registrationQuestions),
      ticket_names: namePerTicket ? 'per_ticket' : 'per_order',
      video_url: videoUrl.trim(),
      theme_key: themeKey || '',
      spotify_url: spotifyUrl.trim() || null,
      accent_color: accentColor,
    }
    // The zone the event happens in (eventTz above): the one its times were
    // entered in, stored so every reader agrees.
    if (!isEdit || eventTz !== (typeof event?.timezone === 'string' ? event.timezone : '')) {
      data.timezone = eventTz
    }
    return { data, cleanTiers, isRsvp }
  }

  // Everything the sign-up round trip must preserve: the event payload, the
  // tier set, the recurrence plan, and a timestamp so stale drafts (a shared
  // device, an abandoned tab) expire instead of ambushing the next person.
  const snapshotDraft = () => {
    const { data, cleanTiers } = buildEventData()
    return {
      ...data,
      tiers: cleanTiers,
      recurrence,
      recurrence_mode: recurrenceMode,
      recurrence_count: recurrenceCount,
      recurrence_end_date: recurrenceEndDate,
      saved_at: Date.now(),
    }
  }

  // ── Guest draft: autosave ─────────────────────────────────────────────
  // Debounced snapshot on every change while composing signed-out, so even a
  // closed tab keeps the work. A poster alone (no title yet) also counts —
  // otherwise that upload would be orphaned. (organizer_id in the snapshot is
  // '' and is ignored on restore.)
  useEffect(() => {
    if (!guest) return
    const id = setTimeout(() => {
      try {
        if (!title.trim() && !bannerUrl) return
        localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshotDraft()))
      } catch {
        /* storage unavailable — the save click still carries the draft */
      }
    }, 600)
    return () => clearTimeout(id)
  })

  /**
   * Bring an event's `ticket_tiers` docs in line with the editor, IN PLACE.
   *
   * This used to delete every tier and insert fresh ones with
   * `sold_quantity: 0`, which reset every sold count (checkout reads
   * `total_quantity - sold_quantity`, so an edited event could oversell) and
   * gave the tiers new ids (orphaning every ticket's `tier_id`). Now a row
   * loaded from a doc updates that doc's EDITABLE fields only; a new row is
   * inserted; a removed tier is deleted only if nothing was ever sold against
   * it, and otherwise deactivated. See lib/tickets/tier-reconcile.ts.
   *
   * `docIds` are the editor rows' doc ids, parallel to `cleanTiers`. For a
   * series sibling pass `source` (the edited event's tiers as they were before
   * this save): the rows are then matched onto the sibling's OWN tier docs by
   * name / sort_order, so each sibling keeps its own ids and sold counts.
   *
   * Returns this event's tier docs as they were before the write, and the doc
   * id each editor row now lives at (so a second save updates, not re-inserts).
   */
  const syncTiers = async (
    eventId: string,
    cleanTiers: Array<{
      name: string
      price: number
      door_price?: number | null
      quantity: number
      unlimited: boolean
      description: string | null
      is_active: boolean
      max_per_order: number | null
      enable_waitlist: boolean
      sales_start: string | null
      sales_end: string | null
      valid_from: string | null
      valid_until: string | null
    }>,
    isRsvp: boolean,
    opts: { docIds?: Array<string | undefined>; source?: ExistingTier[] } = {}
  ): Promise<{ before: ExistingTier[]; rowDocIds: Array<string | null> }> => {
    const { collection, query, where, getDocs, doc, updateDoc, deleteDoc, limit, db } =
      await getFirestore()
    const snap = await getDocs(query(collection(db, 'ticket_tiers'), where('event_id', '==', eventId)))
    const existing: ExistingTier[] = snap.docs.map((d) => ({ ...(d.data() as any), id: d.id }))

    // An RSVP event sells no tiers (the web composer has never written one) —
    // except the free tier a mobile RSVP keeps its seats in, which is kept
    // (lib/tickets/rsvp-tier.ts): archiving it refused every later RSVP.
    const keepRsvp = isRsvp ? rsvpTierToKeep(existing as Array<ExistingTier & Record<string, any>>) : null
    const rows = isRsvp
      ? keepRsvp
        ? [{ id: keepRsvp.id as string | null, name: String(keepRsvp.name || 'RSVP'), ...rsvpTierFields(keepRsvp) }]
      : []
      : cleanTiers.map((t, i) => ({
          id: (opts.docIds?.[i] || null) as string | null,
          name: t.name,
          quantity: t.quantity,
          fields: t,
        }))
    // RSVP rows already point at this event's own tier.
    if (opts.source && !isRsvp) {
      const siblingIds = matchSiblingTierIds(rows, opts.source, existing)
      rows.forEach((r, i) => (r.id = siblingIds[i]))
    }
    const plan = planTierSync(existing, rows)
    const now = new Date().toISOString()
    const rowDocIds: Array<string | null> = rows.map(() => null)
    // Every editable field, and ONLY those: sold_quantity, created_at and
    // event_id are never written on an update.
    const editable = (t: (typeof cleanTiers)[number]) => ({
      name: t.name,
      price: t.price,
      door_price: t.door_price ?? null,
      unlimited: t.unlimited,
      description: t.description,
      is_active: t.is_active,
      max_per_order: t.max_per_order,
      enable_waitlist: t.enable_waitlist,
      // Per-tier sale window (ISO 8601 strings, or null for no bound).
      sales_start: t.sales_start,
      sales_end: t.sales_end,
      // Per-tier entry (validity) window (ISO 8601 strings, or null).
      valid_from: t.valid_from,
      valid_until: t.valid_until,
    })

    for (const u of plan.updates) {
      await updateDoc(doc(db, 'ticket_tiers', u.id), {
        ...editable(u.fields),
        total_quantity: u.totalQuantity,
        sort_order: u.sortOrder,
        updated_at: now,
      })
      rowDocIds[u.sortOrder] = u.id
    }
    if (plan.inserts.length > 0) {
      const { data: inserted, error } = await (await getShim()).from('ticket_tiers').insert(
        plan.inserts.map((ins) => ({
          ...editable(ins.fields),
          event_id: eventId,
          total_quantity: ins.totalQuantity,
          sold_quantity: 0,
          sort_order: ins.sortOrder,
        }))
      )
      // Fail the save: an event without its tiers can't sell, and a success
      // toast over that hid it until a buyer hit it.
      if (error) {
        console.error('Error saving ticket tiers:', error)
        throw error
      }
      const insertedRows = Array.isArray(inserted) ? inserted : []
      plan.inserts.forEach((ins, k) => {
        const id = insertedRows[k]?.id
        if (id) rowDocIds[ins.sortOrder] = String(id)
      })
    }
    for (const o of plan.orphans) {
      let referencing = 0
      if (o.action === 'check_tickets') {
        // A counter of 0 is not proof: the old replace-on-save reset counters.
        // Any ticket carrying this tier_id keeps the doc alive. (Equality on
        // event_id lets the tickets read rule prove the organizer owns them.)
        try {
          const tix = await getDocs(
            query(
              collection(db, 'tickets'),
              where('event_id', '==', eventId),
              where('tier_id', '==', o.id),
              limit(1)
            )
          )
          referencing = tix.size
        } catch (e) {
          // Can't prove it has no tickets: keep it (deactivated) rather than delete.
          console.warn('Ticket lookup for removed tier failed; deactivating instead', e)
          referencing = 1
        }
      }
      if (resolveOrphan(o.soldQuantity, referencing) === 'delete') {
        await deleteDoc(doc(db, 'ticket_tiers', o.id))
      } else {
        // Stops selling (every purchase route refuses is_active === false).
        // `archived` keeps it out of the editor, so it isn't mistaken for a
        // hidden tier and brought back on the next save.
        await updateDoc(doc(db, 'ticket_tiers', o.id), { is_active: false, archived: true, updated_at: now })
      }
    }
    return { before: existing, rowDocIds }
  }

  /**
   * After the tiers are written: add-ons limited to a ticket row that had no
   * doc id yet now point at its new doc. One extra write, only when needed.
   */
  const remapAddOnTiers = async (eventId: string, rowDocIds: Array<string | null>) => {
    if (!addOnsAllowed || !draftsAwaitTierIds(addOnDrafts, savedTierDocIds)) return
    const map: Record<string, string> = {}
    tiers.forEach((tr, i) => {
      const id = rowDocIds[i] || tr.docId
      if (id) map[tr.id] = id
    })
    const list = addOnsFromDrafts(addOnDrafts, Object.values(map), map, eventTz)
    try {
      await (await getShim()).from('events').update({ add_ons: list, add_ons_enabled: list.length > 0 }).eq('id', eventId)
      // Keep the drafts on doc ids, so the next save needs no remap.
      setAddOnDrafts((prev) => prev.map((d) => ({ ...d, tierIds: savedTierIds(d.tierIds, Object.values(map), map) })))
    } catch (e) {
      // The add-on stays sellable with any ticket; the organizer can tick it again.
      console.warn('Add-on ticket restriction not saved', e)
    }
  }

  const handleSave = async () => {
    if (flyerUploading) {
      showToast({
        type: 'info',
        title: t('composer.toasts.flyerUploadingTitle', { defaultValue: 'Your flyer is still uploading' }),
        message: t('composer.toasts.flyerUploadingMsg', { defaultValue: 'Save again in a moment, once it is in.' }),
        duration: 4000,
      })
      return
    }
    setAttempted(true)
    if (title.trim().length < 3 || !startDate) {
      showToast({
        type: 'error',
        title: t('composer.toasts.almostTitle', { defaultValue: 'Almost there' }),
        message: t('composer.toasts.almostMsg', {
          defaultValue: 'Add an event name and a start date to continue.',
        }),
        duration: 4000,
      })
      return
    }
    if (!refundPolicyCheck.ok || !capacityTotalCheck.ok) {
      showToast({
        type: 'error',
        title: t('composer.refunds.fixTitle', { defaultValue: 'Check refunds and capacity' }),
        message: t('composer.refunds.fixMsg', { defaultValue: 'Fix the refund policy or event capacity marked in red.' }),
        duration: 5000,
      })
      return
    }
    if (registrationQuestions.some((q) => questionProblem(q) !== null)) {
      showToast({
        type: 'error',
        title: te('registrationQuestions.fixTitle', { defaultValue: 'Check your registration questions' }),
        message: te('registrationQuestions.fixMsg', {
          defaultValue: 'Each question needs its wording, and a choice question at least two choices.',
        }),
        duration: 5000,
      })
      return
    }
    if (addOnDraftProblem) {
      showToast({
        type: 'error',
        title: te('addOns.editor.fixTitle', { defaultValue: 'Check your add-ons' }),
        message: te('addOns.editor.fixMsg', {
          defaultValue: 'Each add-on needs a name and a price above 0, and its sales must end after they start.',
        }),
        duration: 5000,
      })
      return
    }
    if (endMissing) {
      showToast({
        type: 'error',
        title: t('composer.toasts.datesTitle', { defaultValue: 'Check your dates' }),
        message: t('composer.endRequired', {
          defaultValue: 'Add when your event ends, so attendees know how long it runs.',
        }),
        duration: 4000,
      })
      return
    }
    if (endBeforeStart) {
      showToast({
        type: 'error',
        title: t('composer.toasts.datesTitle', { defaultValue: 'Check your dates' }),
        message: t('composer.endError', { defaultValue: 'The end time must be after the start time.' }),
        duration: 4000,
      })
      return
    }
    if (needsLocation) {
      showToast({
        type: 'error',
        title: t('composer.toasts.locationTitle', { defaultValue: 'Add a location' }),
        message: t('composer.toasts.locationMsg', {
          defaultValue: 'In-person events need a venue, address, or city.',
        }),
        duration: 4000,
      })
      return
    }
    if (anyTierPriceUnset) {
      showToast({
        type: 'error',
        title: t('composer.toasts.priceTitle', { defaultValue: 'Set a price for every ticket type' }),
        message: t('composer.toasts.priceMsgToggle', {
          defaultValue:
            'Type a price, or turn on “Make this a free ticket”. A blank price is not the same as free.',
        }),
        duration: 5000,
      })
      return
    }
    if (anyTierBelowMinPrice && minPaidPrice != null) {
      showToast({
        type: 'error',
        title: t('composer.toasts.minPriceTitle', { defaultValue: 'Raise the ticket price' }),
        message: t('composer.toasts.minPriceMsg', {
          amount: minPaidPrice.toFixed(2),
          currency,
          defaultValue:
            'A paid ticket must cost at least {{amount}} {{currency}}. Set a higher price, or make the ticket free.',
        }),
        duration: 5000,
      })
      return
    }
    if (anySaleWindowInvalid) {
      showToast({
        type: 'error',
        title: t('composer.toasts.saleWindowTitle', { defaultValue: 'Check ticket sale windows' }),
        message: t('composer.toasts.saleWindowMsg', {
          defaultValue: 'A ticket’s sales end must be after its sales start.',
        }),
        duration: 4000,
      })
      return
    }
    if (anyQtyBelowSold) {
      showToast({
        type: 'error',
        title: t('composer.toasts.qtyBelowSoldTitle', { defaultValue: 'Check ticket quantities' }),
        message: t('composer.toasts.qtyBelowSoldMsg', {
          defaultValue: 'A ticket type can’t have fewer tickets than it has already sold.',
        }),
        duration: 5000,
      })
      return
    }
    if (anyValidityWindowInvalid) {
      showToast({
        type: 'error',
        title: t('composer.toasts.validityTitle', { defaultValue: 'Check ticket validity windows' }),
        message: t('composer.toasts.validityMsg', {
          defaultValue: 'A ticket’s valid until must be after its valid from.',
        }),
        duration: 4000,
      })
      return
    }
    if (accessCodeInvalid) {
      showToast({
        type: 'error',
        title: t('composer.toasts.accessTitle', { defaultValue: 'Set an access code' }),
        message: hasStoredCode
          ? t('composer.accessCodeError', { defaultValue: 'Access codes must be at least 6 characters.' })
          : t('composer.toasts.accessMsgNew', {
              defaultValue: 'Protected events need an access code of at least 6 characters.',
            }),
        duration: 4000,
      })
      return
    }

    // GUEST: the whole form is valid — park it and walk them through the door.
    // Sign-up (or the become-organizer step) redirects back to
    // /organizer/events/new, whose restore effect picks the draft right up.
    if (guest) {
      try {
        localStorage.setItem(DRAFT_KEY, JSON.stringify(snapshotDraft()))
      } catch {
        /* storage unavailable — they'll retype after sign-in, same as today */
      }
      const target = '/organizer/events/new'
      router.push(
        authed
          ? `/organizer?redirect=${encodeURIComponent(target)}`
          : `/auth/signup?redirect=${encodeURIComponent(target)}`
      )
      return
    }

    setSaving(true)
    try {
      const { data, cleanTiers, isRsvp } = buildEventData()

      // A template poster is redrawn with the event's facts as they are NOW,
      // so changing the title or date after picking it can't leave the old
      // ones on the flyer. If the redraw fails the existing poster stays.
      if (posterSpec) {
        try {
          const url = await makePoster(posterFacts(), posterSpec, (i18n.language || 'ht').slice(0, 2))
          data.banner_image_url = url
          setBannerUrl(url)
        } catch {
          /* keep the poster already on the event */
        }
      }
      // Never save the live preview a holiday template opened with: it is a
      // picture of the poster, not a stored one.
      if (typeof data.banner_image_url === 'string' && data.banner_image_url.startsWith('/api/posters/preview')) {
        data.banner_image_url = null
      }

      // A poster uploaded while signed out lives under guest-uploads/ with a
      // 7-day expiry — move it to its permanent home before the event points
      // at it. If the move fails we keep the guest URL: the event still
      // renders, and the cleanup cron never deletes a referenced file.
      if (typeof data.banner_image_url === 'string' && data.banner_image_url.includes('guest-uploads%2F')) {
        try {
          const res = await fetch('/api/guest-upload/promote', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: data.banner_image_url }),
          })
          const body = await res.json().catch(() => ({}))
          if (res.ok && body?.url) {
            data.banner_image_url = body.url
            setBannerUrl(body.url)
          }
        } catch {
          /* keep the guest URL — see above */
        }
      }

      // Hash + write the access code to events/{id}/private/access when the event
      // is protected AND a non-empty code was typed. A blank code (edit mode)
      // intentionally preserves any existing hash. Plaintext is never persisted.
      const writeAccessHash = async (eventId: string) => {
        if (!passwordProtected) return
        const code = accessCode.trim()
        if (!code) return
        const codeHash = await sha256Hex(code)
        const { doc, setDoc, serverTimestamp, db } = await getFirestore()
        await setDoc(doc(db, 'events', eventId, 'private', 'access'), {
          code_hash: codeHash,
          updated_at: serverTimestamp(),
        })
      }

      // ----- EDIT: update the existing event -----
      if (isEdit) {
        if (isDemoMode()) {
          await new Promise((r) => setTimeout(r, 500))
          showToast({
            type: 'success',
            title: t('composer.toasts.savedTitle', { defaultValue: 'Changes saved' }),
            message: t('composer.toasts.demoMode', { defaultValue: 'Demo mode.' }),
            duration: 3000,
          })
          return
        }
        // Never relabel an existing event's country (this composer only offers
        // Haiti, so it used to stamp 'HT' over US/CA events), and never change
        // the currency of an event that has sold: firestore.rules refuses both
        // once tickets_sold > 0, and payouts value each sale in the currency it
        // was sold in. A field missing on the stored doc stays missing.
        const editData: Record<string, any> = withStoredMoneyFields(data, event)
        // A copy kept in sync from Eventbrite (lib/import/eventbrite-sync): once
        // edited here, the sync only refreshes its time, link and publication.
        // firestore.rules lets a client set just this one flag.
        const imported = (event as any)?.imported
        if (imported?.source === 'eventbrite' && imported.locally_edited !== true) {
          editData.imported = { ...imported, locally_edited: true }
        }
        let { error } = await (await getShim()).from('events').update(editData).eq('id', event.id)
        // The kept original is best effort (lib/events/originalFallback).
        if (shouldRetryWithoutOriginal(error, editData)) {
          ;({ error } = await (await getShim()).from('events').update(withoutOriginal(editData)).eq('id', event.id))
        }
        if (error) throw error
        const tierDocIds = tiers.map((tr) => tr.docId)
        const { before: sourceTiers, rowDocIds } = await syncTiers(event.id, cleanTiers, isRsvp, {
          docIds: tierDocIds,
        })
        // The composer stays mounted after an edit save: give freshly inserted
        // rows their new doc ids so saving again updates them in place.
        await remapAddOnTiers(event.id, rowDocIds)
        setTiers((prev) =>
          prev.map((tr, i) => (rowDocIds[i] ? { ...tr, docId: rowDocIds[i] as string } : tr))
        )
        await writeAccessHash(event.id)

        // Optionally fan the same edits out to every sibling in the series. Each
        // sibling keeps its OWN start/end datetimes (and series_id); only the
        // shared fields — and the tier set — are overwritten. Capped at 52.
        let seriesApplied = 0
        if (applyToSeries && seriesId) {
          const { data: siblings } = await (await getShim())
            .from('events')
            .select('*')
            .eq('series_id', seriesId)
            // The org's own events: the only unfiltered read firestore.rules
            // allow (private events).
            .eq('organizer_id', String(event?.organizer_id || data.organizer_id || ''))
          const list = Array.isArray(siblings) ? siblings : []
          // Drop each occurrence's own schedule so siblings keep their dates.
          const { start_datetime, end_datetime, ...sharedData } = data
          for (const sib of list) {
            if (!sib?.id || sib.id === event.id) continue
            if (seriesApplied >= MAX_RECURRENCE_COUNT) break
            // Each sibling keeps its own stored country, and its currency once it has sold.
            const sibData = withStoredMoneyFields(sharedData, sib)
            const { error: sibErr } = await (await getShim()).from('events').update(sibData).eq('id', sib.id)
            if (sibErr) throw sibErr
            await syncTiers(sib.id, cleanTiers, isRsvp, { docIds: tierDocIds, source: sourceTiers })
            await writeAccessHash(sib.id)
            seriesApplied++
          }
        }

        showToast({
          type: 'success',
          title: t('composer.toasts.savedTitle', { defaultValue: 'Changes saved' }),
          message:
            seriesApplied > 0
              ? seriesApplied === 1
                ? t('composer.toasts.seriesUpdatedOne', {
                    defaultValue: 'Your event and 1 other in the series were updated.',
                  })
                : t('composer.toasts.seriesUpdatedMany', {
                    defaultValue: 'Your event and {{n}} others in the series were updated.',
                    n: seriesApplied,
                  })
              : t('composer.toasts.updatedMsg', { defaultValue: 'Your event has been updated.' }),
          duration: 3000,
        })
        router.refresh()
        return
      }

      // ----- CREATE: insert a new draft -----
      // Seed the moderation fields the admin Events console filters on. Firestore
      // drops docs missing a filtered field, so without these a new draft would be
      // invisible in the admin "Pending" tab (is_published==false && rejected==false).
      const createData = {
        ...data,
        // Every event carries the flag public listings filter on
        // (lib/events/private-access); a new event is public.
        is_private: false,
        created_by: actorId || userId,
        tags: [] as string[],
        is_published: false,
        rejected: false,
        reports_count: 0,
        status: 'draft',
      }
      if (isDemoMode()) {
        await new Promise((r) => setTimeout(r, 600))
        try {
          localStorage.removeItem(DRAFT_KEY)
        } catch {}
        showToast({
          type: 'success',
          title: t('composer.toasts.draftTitle', { defaultValue: 'Draft created' }),
          message: t('composer.toasts.draftDemoMsg', { defaultValue: 'Demo mode. Opening the editor.' }),
          duration: 3000,
        })
        router.push('/organizer/events')
        return
      }

      // Recurrence plan (CREATE-only — edit returns above and never regenerates).
      // A real cadence generates occurrences one cadence apart, all sharing a
      // series_id. The series length is bounded either by an explicit count OR,
      // when the "Until a date" mode is chosen, by stepping the cadence from the
      // base date until the chosen end date (inclusive). Both cap at 52.
      const cadence = recurrence !== 'none' ? recurrence : null
      const baseStart = data.start_datetime ? new Date(data.start_datetime) : null
      const baseEnd = data.end_datetime ? new Date(data.end_datetime) : null
      // Inclusive end-of-day bound so an occurrence landing on the chosen date
      // still counts. Only used when in "until" mode with a valid date.
      const untilBound =
        cadence && recurrenceMode === 'until' && recurrenceEndDate
          ? new Date(`${recurrenceEndDate}T23:59:59`)
          : null
      const useUntil = !!(untilBound && !Number.isNaN(untilBound.getTime()) && baseStart)
      let occurrenceCount: number
      if (cadence && useUntil && baseStart && untilBound) {
        let n = 0
        for (let i = 0; i < MAX_RECURRENCE_COUNT; i++) {
          if (shiftDateByRecurrence(baseStart, cadence, i, eventTz).getTime() > untilBound.getTime()) break
          n = i + 1
        }
        occurrenceCount = Math.max(1, n)
      } else if (cadence) {
        occurrenceCount = Math.max(2, Math.min(MAX_RECURRENCE_COUNT, Math.round(recurrenceCount || 2)))
      } else {
        occurrenceCount = 1
      }
      const recurrenceEndISO = useUntil && untilBound ? untilBound.toISOString() : null

      if (cadence && occurrenceCount > 1) {
        const seriesId = `series_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
        let firstId = ''
        for (let i = 0; i < occurrenceCount; i++) {
          const occData = {
            ...createData,
            start_datetime: baseStart ? shiftDateByRecurrence(baseStart, cadence, i, eventTz).toISOString() : null,
            end_datetime: baseEnd ? shiftDateByRecurrence(baseEnd, cadence, i, eventTz).toISOString() : null,
            is_recurring: true,
            recurrence: cadence,
            series_id: seriesId,
            // Only meaningful in "until" mode; null when the series is bounded by count.
            recurrence_end_date: recurrenceEndISO,
          }
          const { data: occ, error: occErr } = await (await getShim()).from('events').insert(occData).select().single()
          if (occErr) throw occErr
          if (occ?.id) {
            const { rowDocIds: occIds } = await syncTiers(occ.id, cleanTiers, isRsvp)
            await remapAddOnTiers(occ.id, occIds)
            await writeAccessHash(occ.id)
          }
          if (i === 0) firstId = occ?.id || ''
        }
        try {
          localStorage.removeItem(DRAFT_KEY)
        } catch {}
        showToast({
          type: 'success',
          title: t('composer.toasts.seriesTitle', { defaultValue: 'Series created' }),
          message: t('composer.toasts.seriesMsg', {
            defaultValue: '{{n}} events created. Review the first, then Publish below.',
            n: occurrenceCount,
          }),
          duration: 4000,
        })
        if (firstId) router.push(`/organizer/events/${firstId}/edit`)
        else router.push('/organizer/events')
        router.refresh()
        return
      }

      let { data: created, error } = await (await getShim()).from('events').insert(createData).select().single()
      // The kept original is best effort (lib/events/originalFallback).
      if (shouldRetryWithoutOriginal(error, createData)) {
        ;({ data: created, error } = await (await getShim()).from('events').insert(withoutOriginal(createData)).select().single())
      }
      if (error) throw error
      if (created?.id) {
        const { rowDocIds: newIds } = await syncTiers(created.id, cleanTiers, isRsvp)
        await remapAddOnTiers(created.id, newIds)
        await writeAccessHash(created.id)
      }
      try {
        localStorage.removeItem(DRAFT_KEY)
      } catch {}
      showToast({
        type: 'success',
        title: t('composer.toasts.draftTitle', { defaultValue: 'Draft created' }),
        message: t('composer.toasts.draftMsg', { defaultValue: 'Review the details, then Publish below.' }),
        duration: 4000,
      })
      router.push(`/organizer/events/${created.id}/edit`)
      router.refresh()
    } catch (err: any) {
      showToast({
        type: 'error',
        title: isEdit
          ? t('composer.toasts.errSaveTitle', { defaultValue: 'Could not save changes' })
          : t('composer.toasts.errCreateTitle', { defaultValue: 'Could not create event' }),
        // Firestore's own words ("Missing or insufficient permissions") mean nothing to an organizer.
        message: isPermissionDenied(err)
          ? t('composer.toasts.errDenied', {
              defaultValue: 'Your changes could not be saved. Please try again, and contact us if it keeps happening.',
            })
          : err?.message || t('composer.toasts.tryAgain', { defaultValue: 'Please try again.' }),
        duration: 5000,
      })
    } finally {
      setSaving(false)
    }
  }

  // Edit-only: publish / unpublish (verification-gated for paid events).
  const handleTogglePublish = async () => {
    if (!isEdit || !event?.id) return
    const next = !isPublished
    if (next && paidPublishingBlocked) {
      showToast({
        type: 'error',
        title: t('composer.toasts.verifyTitle', { defaultValue: 'Verification required' }),
        message:
          (eligibility && !eligibility.allowed && eligibility.reason) ||
          t('composer.publishGate.generic', {
            defaultValue: 'Finish your payout setup to publish paid events in {{country}}.',
            country: countryDisplayName(country),
          }),
        duration: 5000,
      })
      return
    }
    setPublishing(true)
    try {
      if (isDemoMode()) {
        await new Promise((r) => setTimeout(r, 400))
        setIsPublished(next)
      } else {
        // Publish through the server route so all gates are enforced: for
        // US/CA/FR, identity verification and completed Stripe Connect
        // onboarding (Haiti has no publish-time gate; KYC is at withdrawal). Writing is_published directly from
        // the client would bypass those checks.
        const res = await fetch(`/api/events/${event.id}/publish`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_published: next }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          if (data?.code === MIN_PAID_PRICE_ERROR_CODE && Number.isFinite(Number(data?.minimum))) {
            throw new Error(
              t('composer.toasts.minPriceMsg', {
                amount: Number(data.minimum).toFixed(2),
                currency,
                defaultValue:
                  'A paid ticket must cost at least {{amount}} {{currency}}. Set a higher price, or make the ticket free.',
              })
            )
          }
          throw new Error(
            data?.error || t('composer.toasts.publishStatusErr', { defaultValue: 'Could not update publish status' })
          )
        }
        setIsPublished(next)
        router.refresh()

        // The publish route returns non-blocking advisories — today, an event
        // whose country differs from the connected Stripe account's country
        // (payout lands in the account's currency, after a conversion). Show it
        // long and loud enough to be read; it never stops the publish.
        const publishWarnings: Array<{ message?: string }> = Array.isArray(data?.warnings) ? data.warnings : []
        for (const warning of publishWarnings) {
          if (!warning?.message) continue
          showToast({
            type: 'warning',
            title: t('composer.toasts.payoutWarnTitle', { defaultValue: 'Heads up about your payout' }),
            message: warning.message,
            duration: 12000,
          })
        }
      }
      showToast({
        type: 'success',
        title: next
          ? t('composer.toasts.publishedTitle', { defaultValue: 'Event published' })
          : t('composer.toasts.unpublishedTitle', { defaultValue: 'Moved to draft' }),
        message: next
          ? t('composer.toasts.publishedMsg', { defaultValue: 'Your event is now live.' })
          : t('composer.toasts.unpublishedMsg', { defaultValue: 'Your event is hidden from attendees.' }),
        duration: 3500,
      })
    } catch (err: any) {
      showToast({
        type: 'error',
        title: t('composer.toasts.errUpdateTitle', { defaultValue: 'Could not update' }),
        message: err?.message || t('composer.toasts.tryAgain', { defaultValue: 'Please try again.' }),
        duration: 5000,
      })
    } finally {
      setPublishing(false)
    }
  }

  /* ------------------------------------------------------------------------
   * Surfaces, not outlines.
   *
   * Every row here used to be a 1px hollow rectangle on the same black ground,
   * so a dozen unrelated controls read as one wireframe and nothing looked
   * clickable, typeable or grouped. These four levels replace that: depth does
   * the work borders were doing, and the LEVEL says what a thing is.
   *
   *   panel  0.025  a group's ground; rows inside it divide with a hairline
   *   row    0.03   a static or toggle row — present, not inviting
   *   field  0.05   something you type in; brightens further on focus
   *   inset  0.06   a small field sitting ON a panel, so it still reads as one
   *
   * Outlines survive in exactly one place — the dashed "add another" buttons —
   * because there a dashed edge around empty space is the meaning.
   * ---------------------------------------------------------------------- */
  const rowCls =
    'flex min-h-11 w-full items-center gap-3 rounded-xl bg-surface-low px-4 py-3.5 text-left text-body text-fg-muted transition-colors hover:bg-surface'
  // min-w-0 is load-bearing but NOT sufficient on its own: `field` is used by
  // four `<input type="datetime-local">` (a tier's sales and validity
  // windows), and a native datetime widget carries an intrinsic minimum width
  // it will not shrink below. min-width:0 releases that in Chrome; iOS ignores
  // it and keeps its own control metrics, which is how these ended up hanging
  // ~27px over the card's right edge on a phone while looking correct on every
  // desktop browser. The `appearance: none` that actually settles it is in
  // app/globals.css, applied to all date/time inputs at once — see the long
  // note there before touching sizing on any of these.
  // 16px not 15px: iOS zooms the page on focus below that.
  const field =
    'min-h-11 w-full min-w-0 rounded-xl bg-surface px-4 py-3 text-base text-fg [color-scheme:dark] placeholder:text-fg-subtle transition-colors focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50'
  const inset =
    'rounded-lg bg-surface px-2.5 py-1.5 text-sm text-fg [color-scheme:dark] transition-colors focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50'

  /**
   * Readiness in quarters, in the order the owner asked for: poster first.
   *
   * Each quarter is 25%, all four are required to publish, and the fourth
   * lighting up IS 100%. Poster leads deliberately — it is the thing that
   * actually sells the night, and an event with no artwork is the worst
   * performing card on Discover; the flyer library exists so that no organizer
   * is stuck at 75% for want of a designer.
   */
  const quarters = [
    Boolean(bannerUrl),
    Boolean(title.trim()),
    // When AND where — the end counts now that it is required, so the meter
    // cannot read 100% on an event that will not save.
    Boolean(
      startDate && endDate && endTime && (isOnline || address.trim() || venueName.trim() || city.trim())
    ),
    sellMode === 'rsvp' || tiers.some((tr) => tr.name.trim() && String(tr.price).trim() !== ''),
  ]
  const quartersDone = quarters.filter(Boolean).length
  const readyToPublish = quartersDone === quarters.length

  // What a paid event still needs before it can publish, in the server's own
  // terms (see the eligibility check above). Null when nothing is owed.
  const countryName = t(`composer.country.names.${country}`, { defaultValue: countryDisplayName(country) })
  const linkCls = 'font-medium underline underline-offset-2'
  const paidPublishNotice = missingStep ? (
    <p className="text-center text-xs text-warning-soft">
      {missingStep === 'identity'
        ? t('composer.publishGate.identity', {
            defaultValue:
              'To publish paid events in {{country}}, verify your identity first, then connect Stripe for payouts.',
            country: countryName,
          })
        : missingStep === 'stripe_connect'
        ? t('composer.publishGate.stripeConnect', {
            defaultValue: 'Identity verified. Connect Stripe for payouts to publish paid events in {{country}}.',
            country: countryName,
          })
        : missingStep === 'stripe_onboarding'
        ? t('composer.publishGate.stripeOnboarding', {
            defaultValue:
              'Identity verified. Finish your Stripe onboarding (charges and payouts enabled) to publish paid events in {{country}}.',
            country: countryName,
          })
        : t('composer.publishGate.stripeReconnect', {
            defaultValue:
              'Your Stripe payout account could not be found. Reconnect Stripe to publish paid events in {{country}}.',
            country: countryName,
          })}{' '}
      {isOrgOwner && (
      <a
        href={missingStep === 'identity' ? '/organizer/verify' : '/organizer/settings/payouts'}
        className={`${linkCls} hover:text-warning-soft`}
      >
        {missingStep === 'identity'
          ? t('composer.publishGate.verifyCta', { defaultValue: 'Verify identity' })
          : t('composer.publishGate.stripeCta', { defaultValue: 'Set up Stripe' })}
      </a>
      )}
    </p>
  ) : paidPublishingBlocked && eligibility && !eligibility.allowed && eligibility.reason ? (
    // A block with no organizer step (e.g. a coming-soon market): the server's words.
    <p className="text-center text-xs text-warning-soft">{eligibility.reason}</p>
  ) : haitiVerifyNote ? (
    <p className="text-center text-xs text-fg-muted">
      {t('composer.publishGate.haitiVerifyLater', {
        defaultValue: 'You can publish now. Verify your identity before you withdraw your earnings.',
      })}{' '}
      {isOrgOwner && (
      <a href="/organizer/verify" className={`${linkCls} text-brand-300 hover:text-brand-200`}>
        {t('composer.publishGate.verifyCta', { defaultValue: 'Verify identity' })}
      </a>
      )}
    </p>
  ) : null

  return (
    <div>
      {/* Outside the padded wrapper so it can span the full width and pin
          directly under the navbar, which is what "at the very top of the
          page" means. Same on a phone — the owner asked for it there too. */}
      <FormProgress done={quartersDone} total={quarters.length} underTabs={isEdit} />
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-6 md:py-10">
      {/* Explicit grid placement on desktop so mobile is free to reorder.
          On a phone the stack is: poster, then the form, then the actions.
          It used to be poster+actions first and the form last, which put
          "Continue and sign up to publish" ABOVE the form the organizer had
          not filled in yet. */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_minmax(0,360px)] lg:grid-rows-[auto_1fr]">
        {/* ===================== LEFT — the event ===================== */}
        <div className="order-2 min-w-0 lg:col-start-1 lg:row-span-2 lg:row-start-1">
          {/* Region payout-profile nudge — which profile this event pays through. */}
          {payoutProfileGap && (
            <div className="mb-6 flex items-start gap-3 rounded-xl bg-warning-strong/10 px-4 py-3">
              <Info className="mt-0.5 h-[18px] w-[18px] shrink-0 text-warning-soft" />
              <p className="text-sm leading-relaxed text-fg-soft">
                {payoutProfileGap === 'stripe_connect'
                  ? t('composer.payoutGap.stripe', {
                      defaultValue:
                        'Events in the US, Canada or France pay out through your Stripe profile. It isn’t set up yet, so paid tickets can’t publish.',
                    })
                  : /* Haiti: publishing is NOT gated on the payout profile
                       (lib/events/publish-gate.ts) — only withdrawing is. */
                    t('composer.payoutGap.haitiPublishNow', {
                      defaultValue:
                        'Events in Haiti pay out through your Haiti profile (MonCash or bank). You can publish now; set it up before you withdraw your earnings.',
                    })}{' '}
                {isOrgOwner && (
                <a
                  href="/organizer/settings/payouts"
                  className="font-medium text-warning-soft underline underline-offset-2 hover:text-warning-soft"
                >
                  {t('composer.payoutGap.cta', { defaultValue: 'Set up payouts' })}
                </a>
                )}
              </p>
            </div>
          )}

          {/* Draft signposting — makes the two-step create→edit flow explicit */}
          {isEdit && !isPublished && (
            <div className="mb-6 flex items-start gap-3 rounded-xl bg-surface px-4 py-3">
              <Info className="mt-0.5 h-[18px] w-[18px] shrink-0 text-fg-muted" />
              <p className="text-sm text-fg-soft">
                <span className="font-semibold text-fg">
                  {t('composer.draftBanner.saved', { defaultValue: 'Draft saved.' })}
                </span>{' '}
                {t('composer.draftBanner.mid', { defaultValue: 'Add the finishing touches, then' })}{' '}
                <span className="font-semibold text-fg">
                  {t('composer.draftBanner.publish', { defaultValue: 'Publish' })}
                </span>{' '}
                {t('composer.draftBanner.end', { defaultValue: 'when you’re ready.' })}
              </p>
            </div>
          )}

          {/* Sell Tickets / RSVP / Pay at the door */}
          <div className={`mx-auto grid max-w-lg grid-cols-3 rounded bg-surface p-1 ${sellMode === 'tickets' && !doorLockNotice ? 'mb-8' : 'mb-2'}`}>
            {(['tickets', 'rsvp', 'door'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  // Once anyone has reserved at the door, the event stays pay-at-the-door.
                  if (sellMode === 'door' && m !== 'door' && !canLeaveDoorMode(tiers)) {
                    setDoorLockNotice(true)
                    return
                  }
                  setDoorLockNotice(false)
                  setSellMode(m)
                }}
                aria-pressed={sellMode === m}
                className={`rounded py-2.5 text-sm font-semibold transition-all ${
                  sellMode === m ? 'bg-inverse text-on-inverse' : 'text-fg-muted hover:text-fg'
                }`}
              >
                {m === 'tickets'
                  ? t('composer.sellTickets', { defaultValue: 'Sell Tickets' })
                  : m === 'rsvp'
                    ? t('composer.rsvp', { defaultValue: 'RSVP' })
                    : t('composer.payAtDoor', { defaultValue: 'Pay at the door' })}
              </button>
            ))}
          </div>
          {(sellMode === 'door' || doorLockNotice) && (
          <p className="mx-auto mb-8 max-w-lg text-center text-xs text-fg-muted">
            {doorLockNotice
              ? t('composer.doorLocked', {
                  defaultValue: 'People have reserved at the door. Keep pay at the door or cancel their spots first.',
                })
              : sellMode === 'door'
                ? t('composer.doorHint', {
                    defaultValue: 'People reserve for free and pay you on arrival. Tikem takes no fee.',
                  })
                : ''}
          </p>
          )}
          {sellMode === 'rsvp' && !doorLockNotice && (
            <p className="mx-auto mb-8 max-w-lg text-center">
              <button
                type="button"
                onClick={switchRsvpToTypes}
                className="text-xs font-semibold text-fg-muted underline-offset-2 hover:text-fg hover:underline"
              >
                {t('composer.addTicketTypes', { defaultValue: 'Different kinds of guests? Add ticket types' })}
              </button>
            </p>
          )}

          {/* Title */}
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={t('composer.titlePlaceholder', { defaultValue: 'My event name' })}
            aria-label={tx('event_composer.event_name_required')}
            aria-required="true"
            className="w-full bg-transparent font-display italic text-[clamp(34px,6vw,52px)] leading-[1.04] tracking-tight text-fg placeholder:text-fg-faint focus:outline-none"
          />
          {titleInvalid && (
            <p className="mt-1 text-sm text-danger-soft">
              {t('composer.titleError', { defaultValue: 'Give your event a name (3+ characters).' })}
            </p>
          )}

          {/* Short summary */}
          <div className="mt-4">
            {showSummary || summary ? (
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder={t('composer.summaryPlaceholder', { defaultValue: 'Add a short summary…' })}
                aria-label={tx('event_composer.short_summary')}
                rows={2}
                autoFocus={showSummary}
                className="w-full resize-none bg-transparent text-body leading-relaxed text-fg-muted placeholder:text-fg-faint focus:outline-none"
              />
            ) : (
              <button
                type="button"
                onClick={() => setShowSummary(true)}
                className="inline-flex items-center gap-1.5 rounded bg-surface px-3.5 py-2 text-sm font-medium text-fg-muted transition-colors hover:bg-surface-raised hover:text-fg"
              >
                <Plus className="h-4 w-4" /> {t('composer.shortSummary', { defaultValue: 'Short Summary' })}
              </button>
            )}
          </div>

          {/* Dates */}
          <div className="mt-8 border-t border-line pt-6">
            <SectionTitle icon={CalendarDays}>{t('composer.dates', { defaultValue: 'Dates' })}</SectionTitle>
            <div className="overflow-hidden rounded-xl bg-surface-low">
              {/* Label ABOVE the controls on a phone, beside them from sm.
                  The label and the two triggers cannot share one line at
                  402px — the controls need ~300px of the ~338px available, so
                  a wrapping row split the date from the time. Stacking the
                  label is what buys the controls a full line of their own; the
                  inner group is `flex-nowrap` so the date and time can never
                  separate from each other whatever the locale does to their
                  widths. */}
              <div className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between sm:gap-3">
                <span className="text-body font-medium text-fg">
                  {t('composer.start', { defaultValue: 'Start' })} <span className="text-danger-soft" aria-hidden="true">*</span>
                </span>
                <DateTimeField
                  prefix={tzLabel}
                  date={startDate}
                  time={startTime}
                  onChange={changeStart}
                  invalid={startInvalid}
                  datePlaceholder={t('composer.pickDate', { defaultValue: 'Pick a date' })}
                  timePlaceholder={t('composer.time', { defaultValue: 'Time' })}
                />
              </div>
              <div className="flex flex-col gap-2 border-t border-line px-4 py-3.5 sm:flex-row sm:flex-nowrap sm:items-center sm:justify-between sm:gap-3">
                <span className="text-body font-medium text-fg">
                  {t('composer.end', { defaultValue: 'End' })} <span className="text-danger-soft" aria-hidden="true">*</span>
                </span>
                {/* "Same day as the start" is the single most useful control on
                    an END field: most events end the same night. */}
                <DateTimeField
                  prefix={tzLabel}
                  date={endDate}
                  time={endTime}
                  onChange={(d, tm) => {
                    setEndDate(d)
                    setEndTime(tm)
                  }}
                  min={startDate || undefined}
                  sameAs={startDate || undefined}
                  invalid={endInvalid}
                  datePlaceholder={t('composer.pickDate', { defaultValue: 'Pick a date' })}
                  timePlaceholder={t('composer.time', { defaultValue: 'Time' })}
                />
              </div>
            </div>
            {startInvalid && (
              <p className="mt-1.5 text-sm text-danger-soft">
                {t('composer.startError', { defaultValue: 'Pick when your event starts.' })}
              </p>
            )}
            {endInvalid && (
              <p className="mt-1.5 text-sm text-danger-soft">
                {endMissing
                  ? t('composer.endRequired', {
                      defaultValue: 'Add when your event ends, so attendees know how long it runs.',
                    })
                  : t('composer.endError', {
                      defaultValue: 'The end time must be after the start time.',
                    })}
              </p>
            )}

            {/* National day: one quiet toggle, only when the date is near one. */}
            {eligibleNationalDay && (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-surface-low px-4 py-3.5">
                <span className="min-w-0">
                  <span className="block text-body text-fg-soft">
                    {t('composer.nationalDay.label', { day: nationalDayLabel, defaultValue: 'Part of {{day}}?' })}
                  </span>
                  <span className="mt-0.5 block text-meta text-fg-subtle">
                    {t('composer.nationalDay.hint', { day: nationalDayLabel, defaultValue: 'Feature it on the {{day}} banner.' })}
                  </span>
                </span>
                <Toggle
                  on={nationalDayOn}
                  onChange={setNationalDayOn}
                  label={t('composer.nationalDay.label', { day: nationalDayLabel, defaultValue: 'Part of {{day}}?' })}
                />
              </div>
            )}

            {/* Occasion: None, the one the date falls in, and More. */}
            <OccasionPicker value={occasion} onChange={setOccasion} startDate={startDate} chipClassName={chipCls} />

            {/* Repeats — create-only. Generates a series of independent events. */}
            {!isEdit && (
              <div className="mt-3 rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-body text-fg-soft">
                    <Repeat className="h-4 w-4 text-fg-subtle" /> {t('composer.repeats', { defaultValue: 'Repeats' })}
                  </span>
                  <div className="flex flex-wrap gap-2" role="group" aria-label={tx('event_composer.repeats')}>
                    {RECURRENCE_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setRecurrence(opt.value)}
                        aria-pressed={recurrence === opt.value}
                        className={chipCls(recurrence === opt.value)}
                      >
                        {t(`composer.recurrence.${opt.value}`, { defaultValue: opt.label })}
                      </button>
                    ))}
                  </div>
                </div>
                {recurrence !== 'none' && (
                  <div className="mt-3 space-y-3 border-t border-line pt-3">
                    {/* Bound the series either by a count or by an end date. */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-sm text-fg-muted">{t('composer.ends', { defaultValue: 'Ends' })}</span>
                      <div className="flex flex-wrap gap-2" role="group" aria-label={tx('event_composer.series_length')}>
                        {([
                          ['count', t('composer.forNDates', { defaultValue: 'For N dates' })],
                          ['until', t('composer.untilADate', { defaultValue: 'Until a date' })],
                        ] as const).map(([val, label]) => (
                          <button
                            key={val}
                            type="button"
                            onClick={() => setRecurrenceMode(val)}
                            aria-pressed={recurrenceMode === val}
                            className={chipCls(recurrenceMode === val)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                    {recurrenceMode === 'count' ? (
                      <label className="flex items-center justify-between gap-3">
                        <span className="text-sm text-fg-muted">
                          {t('composer.occurrences', { defaultValue: 'Number of occurrences (2 to 52)' })}
                        </span>
                        <input
                          type="number"
                          min={2}
                          max={MAX_RECURRENCE_COUNT}
                          value={recurrenceCount}
                          onChange={(e) => {
                            const n = Math.round(Number(e.target.value) || 2)
                            setRecurrenceCount(Math.max(2, Math.min(MAX_RECURRENCE_COUNT, n)))
                          }}
                          aria-label={t('composer.occurrencesAria', { defaultValue: 'Number of occurrences' })}
                          className={`w-20 text-right ${inset}`}
                        />
                      </label>
                    ) : (
                      <label className="flex flex-wrap items-center justify-between gap-3">
                        <span className="text-sm text-fg-muted">
                          {t('composer.repeatUntil', { defaultValue: 'Repeat until (max 52 events)' })}
                        </span>
                        <input
                          type="date"
                          min={startDate || undefined}
                          value={recurrenceEndDate}
                          onChange={(e) => setRecurrenceEndDate(e.target.value)}
                          aria-label={t('composer.repeatUntilAria', { defaultValue: 'Repeat until date' })}
                          className={inset}
                        />
                      </label>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Event Details */}
          <div className="mt-8 border-t border-line pt-6">
            <SectionTitle icon={Info}>{t('composer.details', { defaultValue: 'Event Details' })}</SectionTitle>
            <div className="space-y-3">
              {showDescription || description ? (
                <div>
                  {/* Bold, italic and lists, saved as light markdown (lib/richText). */}
                  <FormattingToolbar textareaRef={descriptionRef} value={description} onChange={setDescription} />
                  <textarea
                    ref={descriptionRef}
                    value={description}
                    onChange={(e) => richTextareaChange(e.currentTarget, description, e.target.value, setDescription)}
                    onKeyDown={(e) => richTextareaKeyDown(e, description, setDescription)}
                    placeholder={t('composer.descPlaceholder', { defaultValue: 'Tell people what to expect…' })}
                    aria-label={tx('event_composer.event_description')}
                    rows={6}
                    autoFocus={showDescription}
                    className={field}
                  />
                </div>
              ) : (
                <button type="button" onClick={() => setShowDescription(true)} className={rowCls}>
                  <Pencil className="h-[18px] w-[18px] text-fg-subtle" /> {t('composer.addDescription', { defaultValue: 'Add Description' })}
                </button>
              )}

              {/* Country — stays visible for online events too: it still
                  decides the currency, the fee default and the payout rail. */}
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-meta font-medium text-fg-subtle">
                  <MapPin className="h-4 w-4" /> {t('composer.country.label', { defaultValue: 'Country' })}
                </div>
                {isEdit ? (
                  <p className="text-body text-fg-soft">
                    {t(`composer.country.names.${country}`, { defaultValue: countryDisplayName(country) })}
                    <span className="mt-0.5 block text-xs text-fg-subtle">
                      {t('composer.country.locked', {
                        defaultValue: 'An event’s country is set when it’s created.',
                      })}
                    </span>
                  </p>
                ) : (
                  <div
                    className="flex flex-wrap gap-2"
                    role="radiogroup"
                    aria-label={t('composer.country.label', { defaultValue: 'Country' })}
                  >
                    {COMPOSER_COUNTRIES.map((code) => (
                      <button
                        key={code}
                        type="button"
                        role="radio"
                        aria-checked={country === code}
                        onClick={() => changeCountry(code)}
                        className={chipCls(country === code)}
                      >
                        {t(`composer.country.names.${code}`, { defaultValue: countryDisplayName(code) })}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Online toggle (kept compact) */}
              <div className="flex items-center justify-between rounded-xl bg-surface-low px-4 py-3.5">
                <span className="flex items-center gap-2 text-body text-fg-soft">
                  <Globe className="h-[18px] w-[18px] text-fg-subtle" /> {t('composer.onlineEvent', { defaultValue: 'Online event' })}
                </span>
                <Toggle on={isOnline} onChange={setIsOnline} label={tx('event_composer.online_event')} />
              </div>

              {!isOnline && (
                <>
                  {/* Invalid keeps a ring — an error is the one moment a hard
                      edge is the right signal, and a red FILL would read as a
                      destructive control rather than a field needing input. */}
                  <div
                    className={`flex items-center gap-3 rounded-xl px-4 transition-colors ${
                      locationInvalid
                        ? 'bg-danger-strong/[0.07] ring-1 ring-danger/60'
                        : 'bg-surface focus-within:bg-surface-raised focus-within:ring-2 focus-within:ring-brand-400/50'
                    }`}
                  >
                    <MapPin className="h-[18px] w-[18px] shrink-0 text-fg-subtle" />
                    <input
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder={t('composer.locationPlaceholder', { defaultValue: 'Location / address' })}
                      aria-label={tx('event_composer.location_or_address')}
                      className="w-full bg-transparent py-3.5 text-body text-fg placeholder:text-fg-subtle focus:outline-none"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex items-center gap-3 rounded-xl bg-surface px-4 transition-colors focus-within:bg-surface-raised focus-within:ring-2 focus-within:ring-brand-400/50">
                      <Globe className="h-[18px] w-[18px] shrink-0 text-fg-subtle" />
                      <input
                        value={venueName}
                        onChange={(e) => setVenueName(e.target.value)}
                        placeholder={t('composer.venuePlaceholder', { defaultValue: 'Venue name' })}
                        aria-label={tx('event_composer.venue_name')}
                        className="w-full bg-transparent py-3.5 text-body text-fg placeholder:text-fg-subtle focus:outline-none"
                      />
                    </div>
                    <input
                      value={city}
                      onChange={(e) => setCity(e.target.value)}
                      placeholder={
                        exampleCityForCountry(country)
                          ? t('composer.cityPlaceholderExample', {
                              defaultValue: 'City, e.g. {{city}}',
                              city: exampleCityForCountry(country),
                            })
                          : t('composer.cityPlaceholder', { defaultValue: 'City' })
                      }
                      aria-label="City"
                      className={field}
                    />
                  </div>
                  {locationInvalid && (
                    <p className="text-sm text-danger-soft">
                      {t('composer.locationError', {
                        defaultValue: 'Add a venue, address, or city for in-person events.',
                      })}
                    </p>
                  )}
                </>
              )}

              {/* Venue details: optional facts people ask before they come.
                  Folded behind one quiet row (with a count) so the composer
                  does not grow; chips, not switches, when open. What the place
                  has, accessibility and the setting describe a place, so an
                  online event only keeps the age and the dress code. */}
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <button
                  type="button"
                  onClick={() => setVenueDetailsOpen((v) => !v)}
                  aria-expanded={venueDetailsOpen}
                  className="flex w-full items-center gap-2 text-left text-meta font-medium text-fg-subtle hover:text-fg-muted"
                >
                  <Accessibility className="h-4 w-4" aria-hidden="true" />
                  <span>{t('composer.venueDetails.title', { defaultValue: 'Venue details' })}</span>
                  <span className="font-normal">
                    ·{' '}
                    {venueDetailsCount(venueDetails) > 0
                      ? t('composer.venueDetails.selected', { count: venueDetailsCount(venueDetails) })
                      : t('composer.venueDetails.hint')}
                  </span>
                  <ChevronDown
                    className={`ml-auto h-4 w-4 transition-transform ${venueDetailsOpen ? 'rotate-180' : ''}`}
                    aria-hidden="true"
                  />
                </button>
                {venueDetailsOpen && (
                  <div className="mt-3 space-y-3">
                    {!isOnline && (
                      <>
                        {(
                          [
                            ['facilities', VENUE_FACILITIES],
                            ['accessibility', VENUE_ACCESSIBILITY],
                          ] as const
                        ).map(([group, keys]) => (
                          <div key={group} className="space-y-2">
                            <p className="text-meta text-fg-subtle">{t(`composer.venueDetails.${group}`)}</p>
                            <div className="flex flex-wrap gap-2" role="group" aria-label={t(`composer.venueDetails.${group}`)}>
                              {keys.map((k) => {
                                const on = venueDetails.amenities.includes(k)
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    aria-pressed={on}
                                    onClick={() =>
                                      patchVenueDetails({
                                        amenities: on
                                          ? venueDetails.amenities.filter((a) => a !== k)
                                          : amenityKeysOf([...venueDetails.amenities, k]),
                                      })
                                    }
                                    className={chipCls(on)}
                                  >
                                    {t(`composer.venueDetails.amenities.${k}`)}
                                  </button>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                        <div className="flex flex-wrap gap-2" role="group" aria-label={t('composer.venueDetails.setting')}>
                          {VENUE_SETTINGS.map((k) => {
                            const on = venueDetails.venue_setting === k
                            return (
                              <button
                                key={k}
                                type="button"
                                aria-pressed={on}
                                onClick={() => patchVenueDetails({ venue_setting: on ? null : k })}
                                className={chipCls(on)}
                              >
                                {t(`composer.venueDetails.settings.${k}`)}
                              </button>
                            )
                          })}
                        </div>
                      </>
                    )}
                    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('composer.venueDetails.age')}>
                      {([null, ...AGE_POLICIES] as const).map((k) => (
                        <button
                          key={k ?? 'all'}
                          type="button"
                          role="radio"
                          aria-checked={venueDetails.age_policy === k}
                          onClick={() => patchVenueDetails({ age_policy: k })}
                          className={chipCls(venueDetails.age_policy === k)}
                        >
                          {t(`composer.venueDetails.ages.${k ? k.slice(0, 2) : 'all'}`)}
                        </button>
                      ))}
                    </div>
                    <input
                      value={venueDetails.dress_code || ''}
                      onChange={(e) => patchVenueDetails({ dress_code: e.target.value.slice(0, DRESS_CODE_MAX) || null })}
                      maxLength={DRESS_CODE_MAX}
                      placeholder={t('composer.venueDetails.dressCode')}
                      aria-label={t('composer.venueDetails.dressCode')}
                      className="w-full rounded bg-surface px-3 py-2.5 text-body text-fg placeholder:text-fg-subtle focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50"
                    />
                  </div>
                )}
              </div>

              {/* Category as a Posh-style row of chips */}
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-meta font-medium text-fg-subtle">
                  {/* Tag, not Star: a star means featured/favourite everywhere
                      else in this app, so it read as "star this category". */}
                  <Tag className="h-4 w-4" /> {t('composer.category', { defaultValue: 'Category' })}
                </div>
                <div className="flex flex-wrap gap-2">
                  {CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setCategory(cat)}
                      className={chipCls(category === cat)}
                    >
                      {t(`categories.${cat}`, { defaultValue: cat })}
                    </button>
                  ))}
                </div>
              </div>

              {/* The language(s) it is held in: optional, several allowed. */}
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-meta font-medium text-fg-subtle">
                  <Languages className="h-4 w-4" aria-hidden="true" /> {t('event_languages.title')}
                  <span className="font-normal">· {t('event_languages.composer_hint')}</span>
                </div>
                <div className="flex flex-wrap gap-2" role="group" aria-label={t('event_languages.title')}>
                  {EVENT_LANGUAGES.map(({ code }) => {
                    const on = eventLanguages.includes(code)
                    return (
                      <button
                        key={code}
                        type="button"
                        lang={code}
                        aria-pressed={on}
                        onClick={() =>
                          setEventLanguages((l) => (on ? l.filter((x) => x !== code) : cleanEventLanguages([...l, code])))
                        }
                        className={chipCls(on)}
                      >
                        {eventLanguageLabel(code)}
                      </button>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Tickets */}
          {hasTierRows && (
            <div className="mt-8 border-t border-line pt-6">
              <SectionTitle
                icon={Ticket}
                right={
                  <button
                    type="button"
                    onClick={addTier}
                    aria-label={t('composer.addTicketType', { defaultValue: 'Add ticket type' })}
                    className="inline-flex h-8 w-8 items-center justify-center rounded bg-surface-raised text-fg-muted transition-colors hover:bg-surface-high hover:text-fg"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                }
              >
                {t('composer.tickets', { defaultValue: 'Tickets' })}
              </SectionTitle>

              {/* Currency — follows the country (HT: HTG or USD; US: USD; CA: CAD; FR: EUR) */}
              <div className="mb-3 flex items-center justify-between rounded-xl bg-surface-low px-4 py-3">
                <span className="label-mono text-eyebrow uppercase tracking-wide text-fg-muted">
                  {t('composer.currency', { defaultValue: 'Currency' })}
                </span>
                <div className="flex rounded bg-surface p-0.5" role="group" aria-label={tx('event_composer.ticket_currency')}>
                  {allowedCurrencies.map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => setCurrency(c)}
                      aria-pressed={currency === c}
                      className={`rounded px-3.5 py-1 text-xs font-semibold transition-colors ${
                        currency === c ? 'bg-inverse text-on-inverse' : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      {c}
                    </button>
                  ))}
                </div>
              </div>

              {/* Ready-made types (lib/ticketTypes): one quiet row of chips. */}
              <div className="mb-3 flex items-center gap-2 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                <span className="shrink-0 text-xs text-fg-subtle">{t('composer.ticketTypes', { defaultValue: 'Ready-made types' })}</span>
                {TIER_SETS.map((set) => (
                  <button
                    key={set.key}
                    type="button"
                    onClick={() => applyTierSet(set)}
                    className="h-8 shrink-0 rounded bg-surface px-3 text-xs font-semibold text-fg-muted transition-colors hover:bg-surface-raised hover:text-fg"
                  >
                    {tierSetLabel(set, i18n.language)}
                  </button>
                ))}
              </div>

              {/* Each tier is ONE SUMMARY ROW — name · price · qty — with its
                  windows, description and options behind an expandable panel
                  that starts collapsed. Three tiers used to mean ~27 controls
                  on screen before anyone had typed a name. */}
              <div className="space-y-3">
                {tiers.map((tier, i) => {
                  const isOpen = openTierId === tier.id
                  const panelId = `tier-panel-${tier.id}`
                  const menuOpen = menuTierId === tier.id
                  const rowLabel = tier.name.trim() || `#${i + 1}`
                  return (
                    <div key={tier.id} className="rounded-xl bg-surface-low">
                      {/* ── SUMMARY ROW ───────────────────────────────────
                          An explicit two-line layout, not a wrapping flex.
                          As `flex flex-wrap` the five controls needed ~408px
                          in the ~346px a phone gives, so the row wrapped and
                          the chevron and ⋮ landed wherever there was room —
                          which is why the ⋮ menu, anchored `right-0` to a
                          button that had drifted to the middle of the row,
                          opened off the left edge of the screen. Name on its
                          own line; price and quantity left, actions pinned
                          right, so `right-0` is always the card's right edge.
                          Each cell carries a caption: two right-aligned number
                          boxes side by side are indistinguishable otherwise
                          (owner ask). */}
                      <div className="p-3">
                        <label className="block">
                        <input
                          value={tier.name}
                          onChange={(e) => updateTier(tier.id, { name: e.target.value })}
                          placeholder={t('composer.tierPlaceholder', {
                            defaultValue: 'Ticket type {{n}} (e.g. General, VIP, Early Bird)',
                            n: i + 1,
                          })}
                          aria-label={t('composer.tierNameAria', {
                            defaultValue: 'Ticket type {{n}} name',
                            n: i + 1,
                          })}
                          className="w-full rounded-lg bg-surface px-2 py-2 text-body text-fg placeholder:text-fg-faint transition-colors hover:bg-surface-raised focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50"
                        />
                          <span className="label-mono mt-1 block px-2 text-eyebrow uppercase tracking-wider text-fg-faint">
                            {t('composer.tierNameLabel', { defaultValue: 'Name' })}
                          </span>
                        </label>

                        <div className="mt-2.5 flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2">

                            {/* Price — a free tier reads as a dot + label, never an input of 0. */}
                            {tier.free ? (
                              <DotLabel>{t('composer.tier.free', { defaultValue: 'Free' })}</DotLabel>
                            ) : (
                              <label className="block shrink-0">
                                <input
                                  type="number"
                                  min="0"
                                  value={tier.price}
                                  onChange={(e) => updateTier(tier.id, { price: e.target.value })}
                                  placeholder={currency}
                                  aria-label={t('composer.tierPriceAria', {
                                    defaultValue: 'Price for {{tier}} ({{currency}})',
                                    tier: rowLabel,
                                    currency,
                                  })}
                                  className="w-[5.5rem] rounded-lg bg-surface px-2 py-2 text-right text-base text-fg [color-scheme:dark] placeholder:text-fg-faint transition-colors focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50"
                                />
                                <span className="label-mono mt-1 block text-right text-eyebrow uppercase tracking-wider text-fg-faint">
                                  {sellMode === 'door'
                                    ? t('composer.tierDoorPriceLabel', { defaultValue: 'At the door' })
                                    : t('composer.tierPriceLabel', { defaultValue: 'Price' })}
                                </span>
                              </label>
                            )}

                            {/* Quantity — replaced outright by "Unlimited". */}
                            {tier.unlimited ? (
                              <DotLabel>{t('composer.tier.unlimited', { defaultValue: 'Unlimited' })}</DotLabel>
                            ) : (
                              <label className="block shrink-0">
                                <input
                                  type="number"
                                  min="0"
                                  value={tier.qty}
                                  onChange={(e) => updateTier(tier.id, { qty: e.target.value })}
                                  placeholder={t('composer.qtyShort', { defaultValue: 'Qty' })}
                                  aria-label={t('composer.tierQtyAria', {
                                    defaultValue: 'Quantity for {{tier}}',
                                    tier: rowLabel,
                                  })}
                                  className="w-[4.5rem] rounded-lg bg-surface px-2 py-2 text-right text-base text-fg [color-scheme:dark] placeholder:text-fg-faint transition-colors focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50"
                                />
                                <span className="label-mono mt-1 block text-right text-eyebrow uppercase tracking-wider text-fg-faint">
                                  {t('composer.tierQtyLabel', { defaultValue: 'Qty' })}
                                </span>
                              </label>
                            )}

                            {tier.hidden && (
                              <DotLabel tone="warn">
                                {t('composer.tier.hidden', { defaultValue: 'Hidden' })}
                              </DotLabel>
                            )}
                          </div>

                          {/* Actions, pinned right — so the ⋮ menu's `right-0`
                              is always the card's right edge. */}
                          <div className="flex shrink-0 items-center gap-0.5 pt-0.5">

                        <button
                          type="button"
                          onClick={() => setOpenTierId(isOpen ? null : tier.id)}
                          aria-expanded={isOpen}
                          aria-controls={panelId}
                          aria-label={t('composer.tierDetailsAria', {
                            defaultValue: 'Ticket options for {{tier}}',
                            tier: rowLabel,
                          })}
                          className="shrink-0 rounded-lg p-2 text-fg-subtle transition-colors hover:bg-surface hover:text-fg"
                        >
                          <ChevronDown
                            className={`h-4 w-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
                          />
                        </button>

                        {/* Overflow ⋮ — details, duplicate, delete. */}
                        <div className="relative shrink-0" data-tier-menu>
                          <button
                            type="button"
                            onClick={() => setMenuTierId(menuOpen ? null : tier.id)}
                            aria-haspopup="menu"
                            aria-expanded={menuOpen}
                            aria-label={t('composer.tierMenuAria', {
                              defaultValue: 'More actions for {{tier}}',
                              tier: rowLabel,
                            })}
                            className="rounded-lg p-2 text-fg-subtle transition-colors hover:bg-surface hover:text-fg"
                          >
                            <MoreVertical className="h-4 w-4" />
                          </button>
                          {menuOpen && (
                            <div
                              role="menu"
                              /* max-w clamp as a belt: the anchor is now always the card's
                                 right edge, but a 224px menu must never be able to
                                 exceed a 402px screen minus its margins. */
                              className="absolute right-0 top-10 z-30 w-56 max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-xl bg-surface-raised-solid py-1 shadow-2xl"
                            >
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => {
                                  setOpenTierId(tier.id)
                                  setMenuTierId(null)
                                }}
                                className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-fg-soft transition-colors hover:bg-surface hover:text-fg"
                              >
                                <SlidersHorizontal className="h-4 w-4 shrink-0 text-fg-subtle" />
                                {t('composer.tier.editDetails', { defaultValue: 'Ticket options' })}
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={() => duplicateTier(tier.id)}
                                className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-fg-soft transition-colors hover:bg-surface hover:text-fg"
                              >
                                <Copy className="h-4 w-4 shrink-0 text-fg-subtle" />
                                {t('composer.tier.duplicate', { defaultValue: 'Duplicate tier' })}
                              </button>
                              {tiers.length > 1 && (
                                <button
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    removeTier(tier.id)
                                    setMenuTierId(null)
                                    if (openTierId === tier.id) setOpenTierId(null)
                                  }}
                                  className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-fg-muted transition-colors hover:bg-surface hover:text-danger-soft"
                                >
                                  <Trash2 className="h-4 w-4 shrink-0 text-fg-subtle" />
                                  {t('composer.removeTier', { defaultValue: 'Remove ticket type' })}
                                </button>
                              )}
                            </div>
                          )}
                          </div>
                          </div>
                        </div>
                        {qtyBelowSold(tier) && (
                          <p className="mt-2 text-sm text-danger-soft">
                            {t('composer.qtyBelowSold', {
                              defaultValue: '{{sold}} already sold. The quantity can’t go below that.',
                              sold: tier.soldQuantity || 0,
                            })}
                          </p>
                        )}
                      </div>

                      {/* ── DETAIL PANEL (collapsed by default) ───────── */}
                      {isOpen && (
                        <div id={panelId} className="space-y-3 border-t border-line p-4">
                          {/* Free ticket — the toggle removes the "type 0" hazard at its source. */}
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <span className="flex items-center gap-2 text-body text-fg-soft">
                              {t('composer.tier.makeFree', { defaultValue: 'Make this a free ticket' })}
                              <InfoPopover
                                label={t('composer.tier.makeFree', { defaultValue: 'Make this a free ticket' })}
                                text={t('composer.tier.makeFreeHint', {
                                  defaultValue: 'This ticket is free. Buyers are never charged for it.',
                                })}
                              />
                            </span>
                            <Toggle
                              on={!!tier.free}
                              onChange={(v) => toggleFreeTier(tier.id, v)}
                              label={t('composer.tier.makeFree', { defaultValue: 'Make this a free ticket' })}
                            />
                          </div>

                          {/* Unlimited quantity */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                            <span className="flex items-center gap-2 text-body text-fg-soft">
                              {t('composer.tier.unlimitedQty', { defaultValue: 'Unlimited quantity' })}
                              <InfoPopover
                                label={t('composer.tier.unlimitedQty', { defaultValue: 'Unlimited quantity' })}
                                text={t('composer.tier.unlimitedHint', {
                                  defaultValue: 'No cap on how many of this ticket you can sell.',
                                })}
                              />
                            </span>
                            <Toggle
                              on={!!tier.unlimited}
                              onChange={(v) => toggleUnlimitedTier(tier.id, v)}
                              label={t('composer.tier.unlimitedQty', { defaultValue: 'Unlimited quantity' })}
                            />
                          </div>

                          {/* Per-tier description (the column always existed; web used to null it) */}
                          <div className="border-t border-line pt-3">
                            <label className="block">
                              <span className="label-mono mb-1.5 block text-eyebrow uppercase text-fg-muted">
                                {t('composer.tier.description', { defaultValue: 'Ticket description' })}
                              </span>
                              <textarea
                                value={tier.description || ''}
                                onChange={(e) => updateTier(tier.id, { description: e.target.value })}
                                rows={2}
                                placeholder={t('composer.tier.descriptionPlaceholder', {
                                  defaultValue: 'What does this ticket include?',
                                })}
                                aria-label={t('composer.tierDescAria', {
                                  defaultValue: 'Description for {{tier}}',
                                  tier: rowLabel,
                                })}
                                className={`${field} resize-none`}
                              />
                            </label>
                          </div>

                          {/* Limit purchase quantity — how many of THIS tier one order may hold. */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                            <span className="flex items-center gap-2 text-body text-fg-soft">
                              {t('composer.tier.limitQty', { defaultValue: 'Max per person' })}
                              <InfoPopover
                                label={t('composer.tier.limitQty', { defaultValue: 'Max per person' })}
                                text={t('composer.tier.limitQtyHint', {
                                  defaultValue:
                                    'The most of this ticket one person can take. Free tickets default to 2; paid tickets have no limit unless you set one.',
                                })}
                              />
                            </span>
                            <span className="flex items-center gap-3">
                              {!!tier.maxPerOrder && (
                                <input
                                  type="number"
                                  min="1"
                                  value={tier.maxPerOrder}
                                  onChange={(e) => updateTier(tier.id, { maxPerOrder: e.target.value })}
                                  aria-label={t('composer.tierLimitAria', {
                                    defaultValue: 'Maximum per order for {{tier}}',
                                    tier: rowLabel,
                                  })}
                                  className={`w-20 text-right ${inset}`}
                                />
                              )}
                              <Toggle
                                on={!!tier.maxPerOrder}
                                onChange={(v) => updateTier(tier.id, { maxPerOrder: v ? '4' : '' })}
                                label={t('composer.tier.limitQty', { defaultValue: 'Max per person' })}
                              />
                            </span>
                          </div>

                          {/* Hide the tier — is_active:false. Already honoured by the
                              selector and all three payment-initiation routes. */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                            <span className="flex items-center gap-2 text-body text-fg-soft">
                              {t('composer.tier.hide', { defaultValue: 'Hide this ticket' })}
                              <InfoPopover
                                label={t('composer.tier.hide', { defaultValue: 'Hide this ticket' })}
                                text={t('composer.tier.hideHint', {
                                  defaultValue:
                                    'Hidden tickets never show on the event page and cannot be bought online. Useful for a tier you sell yourself.',
                                })}
                              />
                            </span>
                            <Toggle
                              on={!!tier.hidden}
                              onChange={(v) => updateTier(tier.id, { hidden: v })}
                              label={t('composer.tier.hide', { defaultValue: 'Hide this ticket' })}
                            />
                          </div>

                          {/* Per-tier waitlist */}
                          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
                            <span className="flex items-center gap-2 text-body text-fg-soft">
                              {t('composer.tier.waitlist', { defaultValue: 'Waitlist when sold out' })}
                              <InfoPopover
                                label={t('composer.tier.waitlist', { defaultValue: 'Waitlist when sold out' })}
                                text={t('composer.tier.waitlistHint', {
                                  defaultValue:
                                    'Collect names for this ticket once it sells out. Each ticket type has its own list.',
                                })}
                              />
                            </span>
                            <Toggle
                              on={!!tier.waitlist}
                              onChange={(v) => updateTier(tier.id, { waitlist: v })}
                              label={t('composer.tier.waitlist', { defaultValue: 'Waitlist when sold out' })}
                            />
                          </div>

                          {/* Optional per-tier sale window. Leave blank for no bound. */}
                          <div className="grid grid-cols-1 gap-3 border-t border-line pt-3 sm:grid-cols-2">
                            <label className="block">
                              <span className="label-mono mb-1 block text-eyebrow uppercase text-fg-muted">
                                {t('composer.salesStart', { defaultValue: 'Sales start' })}
                              </span>
                              <input
                                type="datetime-local"
                                /* Sizing for every date/time input lives in
                                   app/globals.css — `min-w-0` alone does NOT
                                   hold on iOS, which is why these spilled out
                                   of the card. Don't re-fix it per field. */
                                value={tier.salesStart || ''}
                                onChange={(e) => updateTier(tier.id, { salesStart: e.target.value })}
                                aria-label={`Ticket type ${i + 1} sales start`}
                                className={field}
                              />
                            </label>
                            <label className="block">
                              <span className="label-mono mb-1 block text-eyebrow uppercase text-fg-muted">
                                {t('composer.salesEnd', { defaultValue: 'Sales end' })}
                              </span>
                              <input
                                type="datetime-local"
                                /* Sizing for every date/time input lives in
                                   app/globals.css — `min-w-0` alone does NOT
                                   hold on iOS, which is why these spilled out
                                   of the card. Don't re-fix it per field. */
                                value={tier.salesEnd || ''}
                                min={tier.salesStart || undefined}
                                onChange={(e) => updateTier(tier.id, { salesEnd: e.target.value })}
                                aria-label={`Ticket type ${i + 1} sales end`}
                                className={field}
                              />
                              {/* The default, said out loud (lib/tickets/tierSalesEnd). */}
                              <span className="mt-1 block text-caption text-fg-muted">
                                {t('composer.salesEndHint', { defaultValue: 'If empty, sales close when the event ends.' })}
                              </span>
                            </label>
                          </div>
                          {saleWindowInvalid(tier) && (
                            <p className="text-sm text-danger-soft">
                              {t('composer.saleWindowError', { defaultValue: 'Sales end must be after sales start.' })}
                            </p>
                          )}
                          {/* Optional per-tier entry (validity) window — when the ticket
                              admits the holder. Leave blank to admit anytime. */}
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="block">
                              <span className="label-mono mb-1 block text-eyebrow uppercase text-fg-muted">
                                {t('composer.validFrom', { defaultValue: 'Valid from' })}
                              </span>
                              <input
                                type="datetime-local"
                                /* Sizing for every date/time input lives in
                                   app/globals.css — `min-w-0` alone does NOT
                                   hold on iOS, which is why these spilled out
                                   of the card. Don't re-fix it per field. */
                                value={tier.validFrom || ''}
                                onChange={(e) => updateTier(tier.id, { validFrom: e.target.value })}
                                aria-label={`Ticket type ${i + 1} valid from`}
                                className={field}
                              />
                            </label>
                            <label className="block">
                              <span className="label-mono mb-1 block text-eyebrow uppercase text-fg-muted">
                                {t('composer.validUntil', { defaultValue: 'Valid until' })}
                              </span>
                              <input
                                type="datetime-local"
                                /* Sizing for every date/time input lives in
                                   app/globals.css — `min-w-0` alone does NOT
                                   hold on iOS, which is why these spilled out
                                   of the card. Don't re-fix it per field. */
                                value={tier.validUntil || ''}
                                min={tier.validFrom || undefined}
                                onChange={(e) => updateTier(tier.id, { validUntil: e.target.value })}
                                aria-label={`Ticket type ${i + 1} valid until`}
                                className={field}
                              />
                            </label>
                          </div>
                          {validityWindowInvalid(tier) && (
                            <p className="text-sm text-danger-soft">
                              {t('composer.validityError', { defaultValue: 'Valid until must be after valid from.' })}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )
                })}

                <button
                  type="button"
                  onClick={addTier}
                  className="flex min-h-11 w-full items-center justify-center gap-2 rounded bg-surface-raised px-4 py-3 text-sm font-semibold text-fg-muted transition-colors hover:bg-surface-high hover:text-fg"
                >
                  <Plus className="h-4 w-4" /> {t('composer.addTicketType', { defaultValue: 'Add ticket type' })}
                </button>
              </div>

              {/* WAITLIST — in plain sight next to the tickets and their quantities.
                  It lived only inside each ticket's collapsed options. This
                  switch turns it on/off for every ticket; each ticket's own
                  options can still differ (VIP can sell out while GA hasn't). */}
              <div className="mt-3 flex items-center justify-between gap-4 rounded bg-surface-low p-4">
                <div>
                  <p className="text-body text-fg-soft">
                    {t('composer.tier.waitlist', { defaultValue: 'Waitlist when sold out' })}
                  </p>
                  <p className="mt-1 text-xs text-fg-subtle">
                    {t('composer.waitlistAllHint', {
                      defaultValue: 'When tickets sell out, people can join a waitlist and get notified if spots open.',
                    })}
                  </p>
                </div>
                <Toggle
                  on={tiers.length > 0 && tiers.every((tr) => !!tr.waitlist)}
                  onChange={(v) => setTiers((prev) => prev.map((tr) => ({ ...tr, waitlist: v })))}
                  label={t('composer.tier.waitlist', { defaultValue: 'Waitlist when sold out' })}
                />
              </div>

              {/* WHO PAYS THE SERVICE FEE — only meaningful once something costs money. */}
              {isPaid && (
                <div className="mt-3 rounded-xl bg-surface-low p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-body text-fg-soft">
                        {t('composer.fee.passTitle', { defaultValue: 'Pass the service fee to buyers' })}
                      </p>
                      <p className="mt-1 text-xs text-fg-subtle">
                        {passFeesToBuyer
                          ? t('composer.fee.onDesc', {
                              defaultValue:
                                'Buyers pay the fee on top of your ticket price. You receive the full price you set.',
                            })
                          : t('composer.fee.offDesc', {
                              defaultValue:
                                'The fee comes out of your ticket price. Buyers pay exactly what you set, and you receive less.',
                            })}
                      </p>
                    </div>
                    <Toggle
                      on={passFeesToBuyer}
                      onChange={setPassFeesToBuyer}
                      label={tx('event_composer.pass_service_fee')}
                    />
                  </div>
                  <p className="mt-3 border-t border-line pt-3 text-xs text-fg-subtle">
                    {feeExample}
                  </p>
                </div>
              )}

              <RefundCapacityFields
                showPolicy={isPaid}
                draft={refundDraft}
                onDraftChange={setRefundDraft}
                capacity={capacityTotalInput}
                onCapacityChange={setCapacityTotalInput}
                ticketsSold={ticketsSoldSoFar}
              />
            </div>
          )}

          {/* Add-ons: paid extras sold with tickets (lib/addons/addOns.ts). */}
          {sellMode === 'tickets' && addOnsAllowed && (
            <div className="mt-8 border-t border-line pt-6">
              <SectionTitle
                icon={ShoppingBag}
                info={te('addOns.editor.info', {
                  defaultValue: 'Bottle packages, VIP upgrades, parking, drinks or merch, bought with the tickets.',
                })}
              >
                {te('addOns.editor.title', { defaultValue: 'Add-ons' })}
              </SectionTitle>
              <AddOnsEditor
                drafts={addOnDrafts}
                onChange={setAddOnDrafts}
                tiers={tiers.map((tr) => ({ key: tr.id, docId: tr.docId, name: tr.name }))}
                currency={currency}
              />
            </div>
          )}

          {/* Guestlist — the lineup: artists, hosts & special guests joining */}
          <div className="mt-8 border-t border-line pt-6">
            {/* The standing paragraph of explanation is now an (i) popover;
                the show-on-page toggle moved into advanced Page Settings. */}
            <SectionTitle
              icon={Users}
              info={t('composer.guestlistHint', {
                defaultValue: 'Add the artists, hosts, DJs and special guests performing or joining your event.',
              })}
            >
              {t('composer.guestlist', { defaultValue: 'Guestlist' })}
            </SectionTitle>

            <div className="space-y-4 rounded-xl bg-surface-low p-4">
              {/* How the list appears to the public, chosen against a live
                  preview of the row the event page will draw. */}
              <GuestlistVisibilityPicker
                value={guestlistVisibility}
                onChange={setGuestlistVisibility}
                faces={guests.map((g) => ({ id: g.id, name: g.name, photoUrl: g.photoUrl }))}
              />
              {guestlistVisibility !== 'hidden' && (
                <div className="flex items-center justify-between rounded bg-surface-low px-4 py-3.5">
                  <span className="text-body text-fg-soft">
                    {t('composer.showGoingCount', { defaultValue: 'Show how many are going' })}
                  </span>
                  <Toggle
                    on={showGoingCount}
                    onChange={setShowGoingCount}
                    label={t('composer.showGoingCount', { defaultValue: 'Show how many are going' })}
                  />
                </div>
              )}

              <div className="h-px bg-surface-raised" />

              {/* The bill so far, in running order. Each row is the whole entry
                  in miniature, face, name, role, set time, whether a link is
                  attached, and clicking it reopens the editor. */}
              {guests.length > 0 && (
                <div className="space-y-2">
                  {guests.map((g, i) => (
                    <div
                      key={g.id}
                      className="flex items-center gap-3 rounded-lg bg-surface px-3 py-2.5"
                    >
                      <button
                        type="button"
                        onClick={() => openEditGuest(g)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left"
                        aria-label={t('composer.editGuest', { defaultValue: 'Edit {{name}}', name: g.name })}
                      >
                        {g.photoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={g.photoUrl}
                            alt=""
                            className="h-10 w-10 shrink-0 rounded-full object-cover"
                          />
                        ) : (
                          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-surface text-sm font-bold text-fg">
                            {g.name.charAt(0).toUpperCase()}
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body font-semibold text-fg">{g.name}</span>
                          <span className="flex items-center gap-1.5 text-xs text-fg-subtle">
                            <span>{t(`composer.roles.${g.role}`, { defaultValue: g.role })}</span>
                            {g.startTime && (
                              <>
                                <span aria-hidden>·</span>
                                <span>
                                  {g.startTime}
                                  {g.endTime ? `, ${g.endTime}` : ''}
                                </span>
                              </>
                            )}
                            {g.link && <Link2 className="h-3 w-3" aria-hidden />}
                          </span>
                        </span>
                      </button>
                      {/* Running order. Both arrows always render (disabled at
                          the ends) so the row's controls never shift position
                          as entries move. */}
                      <span className="flex shrink-0 flex-col">
                        <button
                          type="button"
                          onClick={() => moveGuest(g.id, -1)}
                          disabled={i === 0}
                          className="rounded p-0.5 text-fg-subtle transition-colors hover:text-fg disabled:opacity-20 disabled:hover:text-fg-subtle"
                          aria-label={t('composer.moveUp', { defaultValue: 'Move earlier' })}
                        >
                          <ChevronUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => moveGuest(g.id, 1)}
                          disabled={i === guests.length - 1}
                          className="rounded p-0.5 text-fg-subtle transition-colors hover:text-fg disabled:opacity-20 disabled:hover:text-fg-subtle"
                          aria-label={t('composer.moveDown', { defaultValue: 'Move later' })}
                        >
                          <ChevronDown className="h-3.5 w-3.5" />
                        </button>
                      </span>
                      <button
                        type="button"
                        onClick={() => removeGuest(g.id)}
                        className="shrink-0 rounded-lg p-1.5 text-fg-subtle transition-colors hover:bg-surface-low hover:text-danger-soft"
                        aria-label={t('composer.removeGuest', { defaultValue: 'Remove {{name}}', name: g.name })}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={openNewGuest}
                className="flex min-h-11 w-full items-center justify-center gap-2 rounded bg-surface-raised px-4 py-3 text-sm font-semibold text-fg-muted transition-colors hover:bg-surface-high hover:text-fg"
              >
                <Plus className="h-4 w-4" /> {t('composer.addToGuestlist', { defaultValue: 'Add to guestlist' })}
              </button>
            </div>
          </div>

          {/* The entry editor. Signed-out visitors upload the photo through the
              same guest-upload route as the poster, so a lineup can be built
              before there is an account. */}
          {guestDraft && (
            <GuestEditorSheet
              draft={guestDraft}
              roles={GUEST_ROLES}
              isNew={guestDraftIsNew}
              endpoint={guest ? '/api/guest-upload' : undefined}
              onPatch={patchGuestDraft}
              onSave={saveGuestDraft}
              onCancel={() => setGuestDraft(null)}
            />
          )}

          {/* ADVANCED — one control instead of two more sections shouting on
              first load. Title, dates, location and tickets stay open above;
              everything here is a refinement, not a requirement. Conditional
              render (not opacity) so collapsed controls are untabbable. */}
          <div className="mt-8 border-t border-line pt-6">
            <button
              type="button"
              onClick={() => setAdvancedOpen((v) => !v)}
              aria-expanded={advancedOpen}
              className="flex w-full items-center justify-between rounded-xl px-1 py-2 text-left transition-colors hover:bg-surface-low"
            >
              <span className="flex items-center gap-2 text-body font-medium text-fg-soft">
                <Settings className="h-4 w-4 text-fg-subtle" />
                {advancedOpen
                  ? t('composer.hideAdvanced', { defaultValue: 'Hide advanced settings' })
                  : t('composer.showAdvanced', { defaultValue: 'Advanced settings' })}
              </span>
              <ChevronDown
                className={`h-4 w-4 shrink-0 text-fg-subtle transition-transform duration-200 ${
                  advancedOpen ? 'rotate-180' : ''
                }`}
              />
            </button>
          </div>

          {advancedOpen && (
            <>
          {/* The "Event Features — coming soon" row that used to sit here
              promised exactly what the Guestlist section above now does
              (performers with photos, links and set times), so it was removed
              rather than left contradicting a shipped feature. */}

          {/* Media rows */}
          <div className="mt-8 space-y-3 border-t border-line pt-6">
            {/* Promo video — optional link (persisted as video_url). */}
            <div className="flex items-center gap-3 rounded-xl bg-surface px-4 transition-colors focus-within:bg-surface-raised focus-within:ring-2 focus-within:ring-brand-400/50">
              <Youtube className="h-[18px] w-[18px] shrink-0 text-fg-subtle" />
              <input
                value={videoUrl}
                onChange={(e) => setVideoUrl(e.target.value)}
                placeholder={t('composer.promoVideoPlaceholder', { defaultValue: 'Promo video link (YouTube, Vimeo…)' })}
                aria-label={tx('event_composer.promo_video_link')}
                className="w-full bg-transparent py-3.5 text-body text-fg placeholder:text-fg-subtle focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-between gap-3 text-body text-fg-muted">
              <span className="flex items-center gap-3">
                <ImageIcon className="h-[18px] w-[18px]" /> {t('composer.imageGallery', { defaultValue: 'Image Gallery' })}
              </span>
              <span className="inline-flex select-none items-center rounded bg-surface-raised px-2.5 py-1 text-xs font-semibold uppercase tracking-wide text-fg-muted">
                {t('composer.comingSoon', { defaultValue: 'Coming soon' })}
              </span>
            </div>
          </div>

          {/* Registration questions (lib/registration-questions) */}
          <div className="mt-8 border-t border-line pt-6">
            <SectionTitle
              icon={ClipboardList}
              info={te('registrationQuestions.info', {
                defaultValue: 'Ask people something when they register: an emergency contact, past experience, dietary needs.',
              })}
            >
              {te('registrationQuestions.title', { defaultValue: 'Registration questions' })}
            </SectionTitle>
            {/* A name for every ticket, or one per order (lib/tickets/holder-names). */}
            <div className="mb-4 flex items-center justify-between gap-3">
              <span className="flex items-center gap-2 text-body text-fg-soft">
                {te('ticketNames.setting', { defaultValue: 'Ask a name for every ticket' })}
                <InfoPopover
                  label={te('ticketNames.setting', { defaultValue: 'Ask a name for every ticket' })}
                  text={te('ticketNames.settingHint', {
                    defaultValue: 'When someone books several tickets, they enter who each one is for. Turn off to ask for one name per order.',
                  })}
                />
              </span>
              <Toggle
                on={namePerTicket}
                onChange={setNamePerTicket}
                label={te('ticketNames.setting', { defaultValue: 'Ask a name for every ticket' })}
              />
            </div>
            <RegistrationQuestionsEditor
              value={registrationQuestions}
              onChange={setRegistrationQuestions}
              hasRegistrations={isEdit && Number((event as any)?.tickets_sold || 0) > 0}
            />
          </div>

          {/* Page Settings */}
          <div className="mt-8 border-t border-line pt-6">
            <SectionTitle icon={Settings}>{t('composer.pageSettings', { defaultValue: 'Page Settings' })}</SectionTitle>
            <div className="space-y-3">
              {/* Visibility (lib/events/visibility), stored as `show_on_explore`.
                  Unlisted (false) keeps the event off Home and its rails,
                  Discover, Search, categories, the public page, sitemaps and
                  digests; its link still works and the page is noindex. */}
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span id="event-visibility-label" className="flex items-center gap-2 text-body text-fg-soft">
                    {showOnExplore ? <Eye className="h-4 w-4 text-fg-subtle" /> : <EyeOff className="h-4 w-4 text-fg-subtle" />}
                    {t('composer.visibility')}
                  </span>
                  <div role="radiogroup" aria-labelledby="event-visibility-label" className="flex gap-2">
                    {(['public', 'unlisted'] as const).map((v) => {
                      const on = (v === 'unlisted') === !showOnExplore
                      return (
                        <button
                          key={v}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          onClick={() => setShowOnExplore(v === 'public')}
                          className={chipCls(on)}
                        >
                          {t(v === 'public' ? 'composer.visibilityPublic' : 'composer.visibilityUnlisted')}
                        </button>
                      )
                    })}
                  </div>
                </div>
                <p className="mt-2 text-meta text-fg-subtle">
                  {t(showOnExplore ? 'composer.visibilityPublicHint' : 'composer.visibilityUnlistedHint')}
                </p>
              </div>
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-body text-fg-soft">
                    <Lock className="h-4 w-4 text-fg-subtle" /> {t('composer.passwordProtected', { defaultValue: 'Password Protected Event' })}
                  </span>
                  <Toggle on={passwordProtected} onChange={setPasswordProtected} label={tx('event_composer.password_protected')} />
                </div>
                {passwordProtected && (
                  <div className="mt-3 border-t border-line pt-3">
                    <input
                      type="text"
                      value={accessCode}
                      onChange={(e) => setAccessCode(e.target.value)}
                      placeholder={
                        hasStoredCode
                          ? t('composer.accessCodePlaceholderEdit', {
                              defaultValue: 'New access code (blank keeps current)',
                            })
                          : t('composer.accessCodePlaceholderNew', {
                              defaultValue: 'Access code (min 6 characters)',
                            })
                      }
                      aria-label={tx('event_composer.access_code')}
                      autoComplete="off"
                      className={`${field} ${accessCodeInvalid ? 'border-danger/60' : ''}`}
                    />
                    {accessCodeInvalid ? (
                      <p className="mt-1.5 text-sm text-danger-soft">
                        {t('composer.accessCodeError', { defaultValue: 'Access codes must be at least 6 characters.' })}
                      </p>
                    ) : (
                      <p className="mt-1.5 text-xs text-fg-subtle">
                        {t('composer.accessCodeHint', {
                          defaultValue:
                            'Attendees must enter this code to view and buy. It’s stored hashed, so we never keep the plain code.',
                        })}
                      </p>
                    )}
                  </div>
                )}
              </div>
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-body text-fg-soft">
                    <UserCheck className="h-4 w-4 text-fg-subtle" /> {t('attend_requests.composer.require_approval')}
                  </span>
                  <Toggle
                    on={requiresApproval && !isPaid}
                    onChange={setRequiresApproval}
                    disabled={isPaid}
                    label={t('attend_requests.composer.require_approval')}
                  />
                </div>
                <p className="mt-1.5 text-xs text-fg-subtle">
                  {isPaid
                    ? t('attend_requests.composer.paid_disabled')
                    : t('attend_requests.composer.require_approval_hint')}
                </p>
                {requiresApproval && !isPaid && (
                  <div className="mt-4 space-y-4">
                    <div>
                      <span className="text-xs text-fg-muted">{t('draws.composer.how_chosen')}</span>
                      <div role="radiogroup" aria-label={t('draws.composer.how_chosen')} className="mt-2 grid grid-cols-2 gap-1.5">
                        {(['host', 'draw'] as const).map((m) => (
                          <button
                            key={m}
                            type="button"
                            role="radio"
                            aria-checked={selectionMode === m}
                            onClick={() => setSelectionMode(m)}
                            className={`min-h-10 rounded px-3 py-2 text-sm font-semibold transition-colors ${
                              selectionMode === m ? 'bg-inverse text-on-inverse' : 'bg-surface-raised text-fg-muted hover:bg-surface-high'
                            }`}
                          >
                            {t(m === 'host' ? 'draws.composer.mode_host' : 'draws.composer.mode_draw')}
                          </button>
                        ))}
                      </div>
                      <p className="mt-1.5 text-xs text-fg-subtle">
                        {selectionMode === 'draw'
                          ? t('draws.composer.mode_draw_hint', { max: BONUS_ENTRIES_MAX })
                          : t('draws.composer.mode_host_hint')}
                      </p>
                    </div>
                    {selectionMode === 'draw' && (
                      <>
                        <label className="block">
                          <span className="text-xs text-fg-muted">{t('draws.composer.closes_at')}</span>
                          <input
                            type="datetime-local"
                            value={drawClosesAt}
                            onChange={(e) => setDrawClosesAt(e.target.value)}
                            aria-label={t('draws.composer.closes_at')}
                            className={`${field} mt-1.5`}
                          />
                          <span className="mt-1 block text-xs text-fg-subtle">{t('draws.composer.closes_at_hint')}</span>
                        </label>
                        <div>
                          <span className="text-xs text-fg-muted">{t('draws.composer.confirm_window')}</span>
                          <div role="radiogroup" aria-label={t('draws.composer.confirm_window')} className="mt-2 flex flex-wrap gap-1.5">
                            {DRAW_CONFIRM_HOURS_OPTIONS.map((h) => (
                              <button
                                key={h}
                                type="button"
                                role="radio"
                                aria-checked={drawHours === h}
                                onClick={() => setDrawHours(h)}
                                className={`min-h-10 min-w-[56px] rounded px-3 py-1.5 text-sm font-semibold transition-colors ${
                                  drawHours === h ? 'bg-inverse text-on-inverse' : 'bg-surface-raised text-fg-muted hover:bg-surface-high'
                                }`}
                              >
                                {t('draws.composer.hours', { count: h })}
                              </button>
                            ))}
                          </div>
                          <span className="mt-1.5 block text-xs text-fg-subtle">{t('draws.composer.confirm_window_hint')}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-sm text-fg-soft">{t('draws.composer.show_count')}</span>
                          <Toggle on={drawShowCount} onChange={setDrawShowCount} label={t('draws.composer.show_count')} />
                        </div>
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-body text-fg-soft">
                    <Users className="h-4 w-4 text-fg-subtle" /> {t('composer.family', { defaultValue: 'Family registration' })}
                  </span>
                  <Toggle
                    on={familyActive}
                    onChange={setFamilyOn}
                    disabled={isPaid || sellMode === 'door'}
                    label={t('composer.family', { defaultValue: 'Family registration' })}
                  />
                </div>
                <p className="mt-1.5 text-xs text-fg-subtle">
                  {isPaid || sellMode === 'door'
                    ? t('composer.familyFreeOnly', { defaultValue: 'For free events.' })
                    : t('composer.familyHint', { defaultValue: 'One person registers their family; everyone gets their own ticket.' })}
                </p>
                {familyActive && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs text-fg-muted">{t('composer.familyUpTo', { defaultValue: 'People per registration' })}</span>
                    <div role="radiogroup" aria-label={t('composer.familyUpTo', { defaultValue: 'People per registration' })} className="flex flex-wrap gap-1.5">
                      {[2, 3, 4, 5, 6, 7, 8].map((n) => (
                        <button
                          key={n}
                          type="button"
                          role="radio"
                          aria-checked={familySize === n}
                          onClick={() => setFamilySize(n)}
                          className={`min-w-[40px] rounded px-2.5 py-1.5 text-sm font-semibold transition-colors ${
                            familySize === n ? 'bg-inverse text-on-inverse' : 'bg-surface-raised text-fg-muted hover:bg-surface-high'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              {!familyActive && (
              <div className="rounded-xl bg-surface-low px-4 py-3.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-body text-fg-soft">
                    <UserPlus className="h-4 w-4 text-fg-subtle" /> {t('attend_requests.composer.plus_ones')}
                  </span>
                  <div role="radiogroup" aria-label={t('attend_requests.composer.plus_ones')} className="flex gap-1.5">
                    {[0, 1, 2, 3].map((n) => (
                      <button
                        key={n}
                        type="button"
                        role="radio"
                        aria-checked={plusOnesMax === n}
                        onClick={() => setPlusOnesMax(n)}
                        className={`min-w-[44px] rounded px-3 py-1.5 text-sm font-semibold transition-colors ${
                          plusOnesMax === n ? 'bg-inverse text-on-inverse' : 'bg-surface-raised text-fg-muted hover:bg-surface-high'
                        }`}
                      >
                        {n === 0 ? t('attend_requests.composer.plus_ones_off') : `+${n}`}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="mt-1.5 text-xs text-fg-subtle">
                  {plusOnesMax > 0 && effectivePlusOnes < plusOnesMax
                    ? t('attend_requests.composer.plus_ones_capped', { count: effectivePlusOnes, limit: MAX_FREE_TICKETS_PER_PERSON })
                    : t('attend_requests.composer.plus_ones_hint')}
                </p>
              </div>
              )}
            </div>
          </div>
            </>
          )}
        </div>

        {/* ===================== RIGHT — flyer + style ===================== */}
        <div className="order-1 lg:col-start-2 lg:row-start-1">
          <div
            className={`space-y-4 lg:sticky ${
              isEdit ? 'lg:top-[calc(var(--chrome-h)+var(--event-tabs-h)+48px)]' : 'lg:top-24'
            }`}
          >
            {/* Flyer. Guests upload through the API route (storage rules
                require auth for the client SDK); the file waits under
                guest-uploads/ and is promoted to event-images/ at create
                time. Abandoned ones are cleaned up after 7 days. */}
            <ImageUpload
              variant="flyer"
              currentImage={bannerUrl}
              onImageUploaded={(url, extra) => {
                setBannerUrl(url)
                setPosterPhoto(url)
                setPosterSpec(null)
                setPosterOriginal(extra?.originalUrl ? { for: url, url: extra.originalUrl, crop: extra.crop } : null)
              }}
              adjustable={!posterSpec}
              originalImage={keptOriginal.banner_original_url}
              originalCrop={keptOriginal.banner_crop}
              endpoint={guest ? '/api/guest-upload' : undefined}
              onUploadingChange={setFlyerUploading}
              onMakePoster={() => setPosterOpen(true)}
            />
            {posterOpen && (
              <PosterTemplatePicker
                facts={posterFacts()}
                photo={posterPhoto || null}
                occasion={posterOccasion(occasion, startDate, occasionsWithTemplates())}
                onPick={(url, spec) => {
                  setBannerUrl(url)
                  setPosterSpec(spec)
                  setPosterOpen(false)
                }}
                onClose={() => setPosterOpen(false)}
              />
            )}
            {/* Fill from flyer: read the uploaded flyer into the empty fields. */}
            {bannerUrl && !bannerUrl.includes('/posters/') && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={readFlyer}
                  disabled={flyerReading}
                  className="inline-flex h-10 w-full items-center justify-center gap-2 rounded bg-surface-raised px-4 text-meta font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-60"
                >
                  <ScanText className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" />
                  {flyerReading
                    ? t('composer.flyerRead.reading', { defaultValue: 'Reading the flyer…' })
                    : t('composer.flyerRead.button', { defaultValue: 'Fill from flyer' })}
                </button>
                {flyerNote && (
                  <div className="space-y-1 text-xs leading-relaxed text-fg-muted" role="status" aria-live="polite">
                    {'error' in flyerNote ? (
                      <p className="text-danger-soft">{t(`composer.flyerRead.${flyerNote.error}`)}</p>
                    ) : (
                      <>
                        <p>
                          {flyerNote.filled.length
                            ? t('composer.flyerRead.filled', { fields: flyerFieldList(flyerNote.filled) })
                            : t('composer.flyerRead.nothing')}
                        </p>
                        {flyerNote.check.length > 0 && (
                          <p className="flex items-center gap-1.5 text-fg">
                            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" />
                            {t('composer.flyerRead.check', { fields: flyerFieldList(flyerNote.check) })}
                          </p>
                        )}
                        {flyerNote.currency && <p>{t('composer.flyerRead.currency', { currency: flyerNote.currency })}</p>}
                        {flyerNote.personal.length > 0 && (
                          <p>{t('composer.flyerRead.personal', { items: flyerNote.personal.join(', ') })}</p>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Describe the flyer (lib/posterAlt.ts): read aloud for the poster.
                Quiet and optional; left empty, one is built from the facts. */}
            {bannerUrl && (
              <div className="rounded bg-surface-low px-4 py-3 transition-colors focus-within:bg-surface focus-within:ring-2 focus-within:ring-brand-400/50">
                <label htmlFor="composer-poster-alt" className="block text-xs font-semibold text-fg-muted">
                  {t('composer.posterAlt.label')}
                </label>
                <textarea
                  id="composer-poster-alt"
                  value={posterAlt}
                  onChange={(e) => setPosterAlt(e.target.value.slice(0, POSTER_ALT_MAX))}
                  maxLength={POSTER_ALT_MAX}
                  rows={2}
                  placeholder={t('composer.posterAlt.placeholder')}
                  aria-describedby="composer-poster-alt-hint"
                  className="mt-1 w-full resize-none bg-transparent text-body text-fg placeholder:text-fg-subtle focus:outline-none"
                />
                <p id="composer-poster-alt-hint" className="text-xs text-fg-subtle">
                  {t('composer.posterAlt.hint')}
                </p>
              </div>
            )}

            {guest && (
              <p className="-mt-1 text-center text-eyebrow text-fg-subtle">
                {/* Short enough to hold one line at 11px in the 360px poster
                    column and on a phone, in all three locales — the longer
                    sentence wrapped to two and read as a warning. */}
                {t('composer.posterKept', {
                  defaultValue: 'Kept for 7 days while you finish.',
                })}
              </p>
            )}

            {/* Spotify — a real song search. Falls back to the old
                paste-a-URL input when the search route has no credentials. */}
            <SpotifySongPicker value={spotifyUrl} onChange={setSpotifyUrl} />

            {/* Accent. The "Title Font" picker that sat here is gone: it saved
                title_font and nothing on the event page or poster card ever
                read it. Event titles use the house display face. */}
            <div className="space-y-3 rounded-xl bg-surface-low p-4">
              {/* The accent is TAKEN FROM THE POSTER, not chosen.
                  A seven-swatch picker used to sit here. It was dead: the
                  chosen hex was written to `accent_color` and read by nothing
                  in the app, so the organizer picked a colour and nothing ever
                  used it. And a colour picked in isolation rarely matches the
                  artwork anyway. The dominant colour of the flyer is extracted
                  client-side and shown here as a read-out, so it is honest
                  about being automatic. */}
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-2 text-sm text-fg-soft">
                  <Palette className="h-4 w-4 text-fg-subtle" />{' '}
                  {t('composer.accentFromPoster', { defaultValue: 'Accent from poster' })}
                </span>
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="h-5 w-5 rounded-full ring-1 ring-line-strong"
                    style={{ backgroundColor: accentColor }}
                  />
                  <span className="font-mono text-eyebrow uppercase text-fg-subtle">
                    {bannerUrl
                      ? accentColor
                      : t('composer.accentAwaitingPoster', { defaultValue: 'add a flyer' })}
                  </span>
                </span>
              </div>
            </div>

            {/* The "Poster Theme" swatch row was here. It pinned the gradient
                used INSTEAD of a flyer, so it did nothing for the great
                majority of events (which have one), and on web it did nothing
                at all: every reader here resolves the gradient from a hash of
                the event id and none consult `theme_key`. Ten near-identical
                teal circles with no explanation, next to the flyer uploader,
                cost more confusion than they bought. `theme_key` itself lives
                on (the mobile composer's picker does work), and is preserved
                through a web edit, see the state initializer. */}

            {/* Series edit — apply shared field changes to every sibling. */}
            {isEdit && seriesId && (
              <label className="flex items-start gap-3 rounded-xl bg-surface-low px-4 py-3.5 text-left transition-colors hover:bg-surface">
                <input
                  type="checkbox"
                  checked={applyToSeries}
                  onChange={(e) => setApplyToSeries(e.target.checked)}
                  aria-label={tx('event_composer.apply_to_series')}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-brand-600 [color-scheme:dark]"
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-2 text-sm font-semibold text-fg">
                    <Repeat className="h-4 w-4 text-fg-subtle" />{' '}
                    {t('composer.applySeries', { defaultValue: 'Apply changes to all events in this series' })}
                  </span>
                  <span className="mt-0.5 block text-xs text-fg-muted">
                    {t('composer.applySeriesHint', {
                      defaultValue: 'Updates every event in the series. Each keeps its own date & time.',
                    })}
                  </span>
                </span>
              </label>
            )}

          </div>
        </div>

        {/* ACTIONS — their own grid cell so mobile can put them last.
            On desktop they sit under the poster in column two, exactly where
            they were; on a phone they follow the form, which is the only place
            a "publish" button makes sense. */}
        <div className="order-3 lg:col-start-2 lg:row-start-2">
          <div className="space-y-4">
            {/* Save / Create */}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className={`w-full rounded px-7 py-3.5 text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                // One white pill per screen: while an unpublished edit shows the
                // white "Publish event" pill below, saving is the secondary action.
                isEdit && !isPublished
                  ? 'bg-surface-raised text-fg hover:bg-surface-high'
                  : 'bg-inverse text-on-inverse hover:bg-inverse-hover'
              }`}
            >
              {guest
                ? authed
                  ? t('composer.continueOrganizer', { defaultValue: 'Continue and set up your organizer profile' })
                  : t('composer.continueSignup', { defaultValue: 'Continue and sign up to publish' })
                : isEdit
                ? saving
                  ? t('composer.saving', { defaultValue: 'Saving…' })
                  : t('composer.saveChanges', { defaultValue: 'Save changes' })
                : saving
                ? t('composer.creating', { defaultValue: 'Creating…' })
                : readyToPublish
                ? t('composer.createEvent', { defaultValue: 'Create Event' })
                : /* Creation always writes is_published:false — publishing is a
                     separate, Stripe-gated step — so below 100% the button says
                     what it actually does instead of implying it goes live. */
                  t('composer.saveDraft', { defaultValue: 'Save as draft' })}
            </button>

            {isEdit ? (
              <>
                <button
                  type="button"
                  onClick={handleTogglePublish}
                  // 100% or nothing, on owner ask: "the last one only lights up
                  // after 100%. then the person can submit the event, otherwise
                  // save as we draft." Unpublishing is never blocked — an
                  // organizer must always be able to take a live event down,
                  // whatever state the form is in.
                  disabled={
                    publishing ||
                    (!isPublished && (paidPublishingBlocked || !readyToPublish))
                  }
                  className={`w-full rounded px-7 py-3 text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-60 ${
                    isPublished
                      ? 'bg-surface-raised text-fg-soft hover:bg-surface-high'
                      : 'bg-inverse text-on-inverse hover:bg-inverse-hover'
                  }`}
                >
                  {publishing
                    ? t('composer.updating', { defaultValue: 'Updating…' })
                    : isPublished
                    ? t('composer.unpublish', { defaultValue: 'Unpublish (move to draft)' })
                    : t('composer.publishEvent', { defaultValue: 'Publish event' })}
                </button>
                {!isPublished && paidPublishNotice}
                {!isPublished && paidPublishingBlocked ? null : !isPublished && !readyToPublish ? (
                  /* A disabled button with no explanation is a dead end. The
                     bar at the top shows HOW far; this says how much is left. */
                  <p className="text-center text-xs text-fg-muted">
                    {t('composer.completeToPublish', {
                      count: quarters.length - quartersDone,
                      defaultValue: 'Fill in {{count}} more of the four to publish. Saved as a draft until then.',
                    })}
                  </p>
                ) : (
                  <p className="text-center text-xs text-fg-muted">
                    {isPublished
                      ? t('composer.liveNote', { defaultValue: 'Live. Visible to attendees.' })
                      : t('composer.draftNote', { defaultValue: 'Draft. Only you can see this.' })}
                  </p>
                )}
              </>
            ) : guest ? (
              <>
                <p className="text-center text-xs text-fg-muted">
                  {t('composer.guestFreeNote', {
                    defaultValue: 'Free to set up. Your draft is saved on this device, so nothing is lost at sign-in.',
                  })}
                </p>
                {isPaid && (
                  <p className="text-center text-xs text-warning-soft/90">
                    {country === 'HT'
                      ? t('composer.guestPaidNoteHaiti', {
                          defaultValue:
                            'Paid events in Haiti can go live right away. Verify your identity before you withdraw your earnings.',
                        })
                      : t('composer.guestPaidNoteStripe', {
                          defaultValue:
                            'Paid events in {{country}} need identity verification and a connected Stripe account before they go live. You can finish setting everything up first.',
                          country: countryName,
                        })}
                  </p>
                )}
              </>
            ) : (
              <>
                <p className="text-center text-xs text-fg-muted">
                  {t('composer.savedPrivateNote', {
                    defaultValue: 'Saved as a private draft. Publish when you’re ready.',
                  })}
                </p>
                {/* Said before the draft exists, so a US/CA/FR organizer learns
                    what publishing will need while still composing. */}
                {paidPublishNotice}
              </>
            )}

            {/* A restored draft always offers a way out — without this, an
                abandoned draft (or a stranger's, on a shared device) re-fills
                the form on every visit with no visible escape. */}
            {draftRestored && !isEdit && (
              <button
                type="button"
                onClick={() => {
                  try {
                    localStorage.removeItem(DRAFT_KEY)
                  } catch {}
                  window.location.reload()
                }}
                className="w-full text-center text-xs text-fg-subtle underline decoration-fg-faint underline-offset-4 transition-colors hover:text-fg-soft"
              >
                {t('composer.startFresh', { defaultValue: 'Not your draft? Start fresh' })}
              </button>
            )}
          </div>
        </div>
      </div>
      </div>
    </div>
  )
}
