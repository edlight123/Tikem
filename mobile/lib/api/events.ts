import { drawConfirmHours } from '../draws';
import { venueDetailsFields, venueDetailsOf } from '../venueDetails';
import { isPubliclyListed } from '../eventVisibility';
import { hasDraftTierIds, remapAddOnTierIds, stripDraftTierIds } from '../addOnDraft';
import { cleanEventLanguages } from '../eventLanguages';
import { parseOccasion } from '../occasions';
import { eventAddOns, type EventAddOn } from '../addOns';
import { cleanPosterAlt } from '../posterAlt';
import { auth, db, storage } from '../../config/firebase';
import {
  collection,
  addDoc,
  doc,
  updateDoc,
  setDoc,
  Timestamp,
  serverTimestamp,
  query,
  where,
  getDoc,
  getDocs,
  deleteDoc,
  limit,
} from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import * as Crypto from 'expo-crypto';
import { isDeviceOnlyImageUri } from '../localImageUri';
import { resolvePosterForUpdate, resolvePosterOriginal, writeWithOriginalFallback } from '../eventSave';
import { profileImageContentType } from '../profileImagePath';
import { hasPaidTier } from '../ticketPricing';
import { plusOnesSetting } from '../attendRequests';
import { familyMax } from '../family';
import { backendJson } from './backend';
import type { DraftDeleteBlock } from '../draftDelete';
import { guestlistVisibilityFrom, showGuestlistFor, type GuestlistVisibility } from '../guestlistVisibility';
import type { LineupRecord } from '../lineup';
import { fromWallClockCarrier, fromZonedParts, isValidZone, toWallClockCarrier } from '../zonedTime';
import {
  planTierSync,
  matchSiblingTierIds,
  resolveOrphan,
  type ExistingTier,
} from '../tierReconcile';
import { normalizeQuestions, type RegistrationQuestion } from '../registrationQuestions';

/** The lowest door price on a pay-at-the-door event, for cards (null otherwise). */
function doorPriceFrom(eventData: { pay_at_door?: boolean; ticket_tiers?: Array<{ door_price?: string }> }): number | null {
  if (eventData.pay_at_door !== true) return null;
  const prices = (eventData.ticket_tiers || []).map((t) => parseFloat(t.door_price || '')).filter((n) => n > 0);
  return prices.length ? Math.min(...prices) : null;
}

/**
 * SHA-256 hex of the trimmed raw access code (trim only; case-sensitive).
 * The plaintext code is NEVER stored — only this hash is written to the
 * private/access doc. Returns null for a blank/whitespace-only code so callers
 * can skip the write entirely.
 */
async function hashAccessCode(rawCode: string): Promise<string | null> {
  const trimmed = (rawCode || '').trim();
  if (!trimmed) return null;
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, trimmed);
}

/**
 * Write the hashed access code to `events/{eventId}/private/access`.
 * Client SDK setDoc — firestore.rules (owned by the web agent) must allow the
 * organizer to write this path. Never call this with a plaintext code on the
 * public event doc.
 */
async function writeAccessHash(eventId: string, codeHash: string): Promise<void> {
  await setDoc(doc(db, 'events', eventId, 'private', 'access'), {
    code_hash: codeHash,
    updated_at: serverTimestamp(),
  });
}

export interface CreateEventData {
  /** The organizer refund policy (mobile/lib/refundPolicy.ts). */
  refund_policy?: import('../refundPolicy').RefundPolicy;
  /** Event-wide capacity across ticket types; null clears it. */
  capacity_total?: number | null;
  title: string;
  description: string;
  category: string;
  banner_image_url: string;
  /**
   * The photo the flyer was cropped from (a file on the phone or a URL in our
   * bucket) and the framing, so "Adjust" can re-frame it (lib/posterOriginal).
   */
  banner_original_url?: string | null;
  banner_crop?: { zoom: number; x: number; y: number } | null;
  venue_name: string;
  country?: string;
  /** Haiti département (optional; city stays the discovery-facing value). */
  department?: string;
  city: string;
  commune: string;
  address: string;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
  timezone: string;
  currency: string;
  ticket_tiers: Array<{
    /**
     * The `ticket_tiers` doc this tier was loaded from (edit mode). Absent for a
     * tier added in this edit. updateEvent UPDATES this doc in place, so its
     * sold count and every ticket's `tier_id` survive the save.
     */
    id?: string;
    /** Local key of a tier not saved yet, for add-ons limited to it (lib/addOnDraft). Never written. */
    key?: string;
    /** Already sold against `id`. Read-only: never written back. */
    sold_quantity?: number;
    name: string;
    price: string;
    /** Pay at the door: the amount owed on arrival (price is then '0'). */
    door_price?: string;
    quantity: string;
    /** Optional per-tier blurb shown on the event detail page. */
    description?: string;
    /** When true the tier has no real cap (quantity carries a large sentinel). */
    unlimited?: boolean;
    /** Optional sale-window start — ISO 8601 datetime; empty/undefined = no lower bound. */
    sale_start?: string;
    /** Optional sale-window end — ISO 8601 datetime; empty/undefined = no upper bound. */
    sale_end?: string;
    /**
     * Optional per-tier ENTRY-admission window (distinct from the sale/purchase
     * window above). ISO 8601 datetime; empty/undefined = admits anytime. Read by
     * the scan/ticket-display layer to gate check-in ("Not valid yet"/"Expired").
     */
    valid_from?: string;
    /** Optional entry-admission end — ISO 8601 datetime; empty/undefined = no upper bound. */
    valid_until?: string;
    /**
     * Most of THIS tier one order may hold. '' / undefined = no per-tier cap.
     * Persisted as `max_per_order` (number | null), the web composer's field.
     */
    max_per_order?: string;
    /** Hidden tiers are persisted as `is_active: false` (web contract). */
    hidden?: boolean;
    /** Per-tier waitlist, persisted as `enable_waitlist` (web contract). */
    waitlist?: boolean;
  }>;
  /** Online event — venue/address/city are blanked on save (web contract). */
  is_online?: boolean;
  /**
   * Who pays the service fee. Resolved by the caller (organizer's choice, else
   * the country default) and stamped on the doc, as the web composer does.
   */
  fee_incidence?: 'buyer' | 'organizer';
  /** The lineup, stored on the doc as `guestlist` — see lib/lineup. */
  guestlist?: LineupRecord[];
  /** Add-ons sold with the tickets (lib/addOns), already normalized by the caller. */
  add_ons?: EventAddOn[];
  /** Registration questions asked at checkout (lib/registrationQuestions); answers live elsewhere. */
  registration_questions?: RegistrationQuestion[];
  /** A name on every ticket (default) or one per order. */
  ticket_names?: 'per_ticket' | 'per_order';
  /** Free RSVP event — no paid tiers; a single free tier caps attendance. */
  is_rsvp?: boolean;
  /** Reserve free, pay the organizer on arrival. */
  pay_at_door?: boolean;
  /** When false the event is hidden from Discover/Explore (share-by-link only). */
  show_on_explore?: boolean;
  /**
   * Organizer poster-theme override. A valid PosterThemeKey pins the poster
   * gradient for this event; '' (default) = Auto (deterministic pick from the
   * seed/category). Persisted so it wins wherever the poster is rendered.
   */
  theme_key?: string;
  /** Optional promo video link. */
  video_url?: string;
  /** "Describe the flyer": what a screen reader says for the poster (lib/posterAlt). */
  poster_alt?: string;
  /**
   * Optional Spotify track URL (`https://open.spotify.com/track/{id}`), picked
   * via song search in the composer. Rendered as the official Spotify embed on
   * the event page; anything unparseable is simply ignored there.
   */
  spotify_url?: string;
  /**
   * How the guest list appears on the event page — see lib/guestlistVisibility.
   * Same three states the web composer writes.
   */
  guestlist_visibility?: GuestlistVisibility;
  /** "Show how many are going" (lib/socialProof): count prints at any capacity. */
  show_going_count?: boolean;
  /** Legacy boolean, derived from guestlist_visibility on write. */
  show_guestlist?: boolean;
  /**
   * The national day this event is tagged for (a lib/nationalDays eventTag),
   * or null. Home's banner and rail list events by it. Same field the web
   * composer writes.
   */
  national_day?: string | null;
  /** The occasion it belongs to (lib/occasions key), or null. Same field the web composer writes. */
  occasion?: string | null;
  /**
   * Recurring-event cadence (create-only). When set to a real cadence and
   * `recurrence_count > 1`, createEvent generates that many independent event
   * docs one cadence apart, all sharing a `series_id`. Defaults to 'none'.
   */
  recurrence?: 'none' | 'daily' | 'weekly' | 'monthly';
  /** TOTAL occurrences incl. the first. Only meaningful when recurring. Capped at 52. */
  recurrence_count?: number;
  /**
   * Recurring "until date" (create-only). ISO date (YYYY-MM-DD). When set with a
   * real cadence, generate occurrences from the base date forward UNTIL this date
   * (inclusive, capped at 52) INSTEAD of by `recurrence_count`. Empty = use count.
   */
  recurrence_end_date?: string;
  /** When true the event is gated behind an access code (public flag on the doc). */
  is_password_protected?: boolean;
  /**
   * Transient plaintext access code. NEVER written to the public event doc — it
   * is hashed (SHA-256) into the private/access subdoc only. Blank keeps any
   * existing code on update.
   */
  access_code?: string;
  /**
   * Approval list (docs/specs/approval-lists-and-plus-ones.md): guests request a
   * spot and the organizer approves. FREE events only: never written true while
   * the event has a paid tier (the Firestore rule refuses that combination).
   */
  requires_approval?: boolean;
  /** Named plus-ones a guest may bring, 0..3 (capped again by the free limit). */
  plus_ones_max?: number;
  /** Draws (mobile/lib/draws.ts): 'draw' fills the approval list by a random draw. */
  selection_mode?: 'host' | 'draw';
  /** The winners' window in hours (2..6). */
  draw_confirm_hours?: number;
  /** Show "N people entered" on the event page. */
  draw_show_count?: boolean;
  /** Venue details (lib/venueDetails): access, setting, age policy, dress code. */
  amenities?: string[];
  venue_setting?: string | null;
  age_policy?: string | null;
  dress_code?: string | null;
  /** The language(s) it is held in (lib/eventLanguages codes); [] = not said. */
  languages?: string[];
  /** Family registration (lib/family): free events only. */
  family_registration?: boolean;
  family_max?: number;
}

/** Hard cap on how many occurrences a single recurring series may generate. */
const MAX_RECURRENCE_COUNT = 52;

/**
 * Shift a base datetime by `i` steps of the given cadence, preserving the
 * time-of-day. Monthly steps clamp the day-of-month to the target month's
 * length (e.g. Jan 31 + 1 month → Feb 28/29) so no occurrence rolls into the
 * following month.
 */
function shiftDateByRecurrence(
  base: Date,
  cadence: 'daily' | 'weekly' | 'monthly',
  i: number,
  zone?: string
): Date {
  // Stepped on the VENUE's calendar (a wall-clock carrier in its zone), so a
  // weekly 7:00 PM stays 7:00 PM local across a daylight-saving change.
  const zoned = !!zone && isValidZone(zone);
  const d = zoned ? toWallClockCarrier(base, zone as string) : new Date(base.getTime());
  if (cadence === 'daily') {
    d.setDate(d.getDate() + i);
  } else if (cadence === 'weekly') {
    d.setDate(d.getDate() + i * 7);
  } else {
    // monthly — clamp day to the target month's length.
    const day = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + i);
    const lastDayOfMonth = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, lastDayOfMonth));
  }
  return zoned ? fromWallClockCarrier(d, zone as string) : d;
}

export interface SaveEventOptions {
  /** When false, the event is saved as an unpublished draft. Defaults to true
   *  (immediate publish) so existing callers keep their behavior. */
  publish?: boolean;
  /**
   * Edit mode only. When true AND the target event carries a `series_id`, the
   * same field updates are applied to every sibling occurrence in the series
   * (EXCEPT each occurrence's own start/end datetimes and the series_id). No-op
   * when the event has no series_id. Defaults to false (edit only this event).
   */
  applyToSeries?: boolean;
  /**
   * Called when the chosen photo could not be uploaded. The event is still
   * saved (without the new photo) so a storage hiccup never blocks it; the
   * caller tells the organizer to add the photo again.
   */
  onPhotoUploadFailed?: () => void;
}

/**
 * Upload a device photo, or null when the upload fails (the failure is
 * reported through options.onPhotoUploadFailed, never thrown).
 */
async function uploadEventImageOrNull(
  organizerId: string,
  uri: string,
  options: SaveEventOptions
): Promise<string | null> {
  try {
    return await uploadEventImage(organizerId, uri);
  } catch (e: any) {
    console.warn('Event photo upload failed; saving without it:', e?.message || e);
    try {
      options.onPhotoUploadFailed?.();
    } catch {
      // A caller's callback never breaks the save.
    }
    return null;
  }
}

/**
 * Build a `ticket_tiers` collection document for a given event/tier. Shared by
 * create, update, and series-sync so every path persists the same tier shape,
 * including the sale window and the entry-validity window.
 */
function buildTierCollectionDoc(
  eventId: string,
  tier: CreateEventData['ticket_tiers'][number],
  index: number
) {
  return {
    event_id: eventId,
    ...tierEditableFields(tier, index),
    sold_quantity: 0,
    created_at: serverTimestamp(),
  };
}

/**
 * The fields an edit may write on an EXISTING tier doc, and nothing else:
 * never sold_quantity, created_at or event_id. `totalQuantity` / `available`
 * come from the reconcile plan (quantity clamped to at least what was sold).
 */
function tierEditableFields(
  tier: CreateEventData['ticket_tiers'][number],
  index: number,
  totalQuantity: number = parseInt(tier.quantity) || 0,
  available: number = totalQuantity
) {
  return {
    name: tier.name,
    price: parseFloat(tier.price) || 0,
    // Pay at the door (lib/payAtDoor): price stays 0, the amount lives here.
    door_price: parseFloat(tier.door_price || '') > 0 ? parseFloat(tier.door_price as string) : null,
    quantity: totalQuantity,
    total_quantity: totalQuantity,
    available,
    // Never the name as a stand-in: that read back as "VIP — VIP" at checkout.
    description: tier.description?.trim() || '',
    unlimited: tier.unlimited || false,
    sort_order: index,
    // Hidden tiers stay sellable by link but never render in the public
    // selector, which queries is_active == true (web contract).
    is_active: !tier.hidden,
    max_per_order: maxPerOrderOf(tier),
    enable_waitlist: !!tier.waitlist,
    // Per-tier sale/purchase window (ISO 8601 strings, or null for no bound).
    sales_start: tier.sale_start ? tier.sale_start : null,
    sales_end: tier.sale_end ? tier.sale_end : null,
    // Per-tier ENTRY-admission window (ISO 8601 strings, or null for no bound).
    valid_from: tier.valid_from ? tier.valid_from : null,
    valid_until: tier.valid_until ? tier.valid_until : null,
    updated_at: serverTimestamp(),
  };
}

/**
 * Bring one event's `ticket_tiers` docs in line with the editor, IN PLACE.
 *
 * This used to delete every doc and re-add them with `sold_quantity: 0`, which
 * reset every sold count (checkout reads `total_quantity - sold_quantity`, so an
 * edited event could oversell) and gave every tier a new id (orphaning each
 * ticket's `tier_id`). Now: a tier carrying the id of a live doc updates that
 * doc's editable fields; a tier without one is added; a removed tier is deleted
 * only when nothing was ever sold against it (counter AND tickets), otherwise it
 * is deactivated (`is_active: false`, `archived: true`). See lib/tierReconcile.
 *
 * For a series sibling pass `source` (the edited event's tier docs before this
 * save): tiers are matched onto the sibling's OWN docs by name / sort_order, so
 * each sibling keeps its own ids and sold counts.
 *
 * Returns the docs as they were before the write, plus the embedded
 * `ticket_tiers` array (with ids + live `available`) for this event's doc.
 */
async function syncTierDocs(
  eventId: string,
  tiers: CreateEventData['ticket_tiers'],
  source?: ExistingTier[]
): Promise<{ before: ExistingTier[]; embedded: ReturnType<typeof buildTierEmbedded>[] }> {
  const snap = await getDocs(query(collection(db, 'ticket_tiers'), where('event_id', '==', eventId)));
  const existing: ExistingTier[] = snap.docs.map((d) => ({ ...(d.data() as any), id: d.id }));

  const rows = tiers.map((tier) => ({
    id: (tier.id || null) as string | null,
    name: tier.name,
    quantity: parseInt(tier.quantity) || 0,
    fields: tier,
  }));
  if (source) {
    const siblingIds = matchSiblingTierIds(rows, source, existing);
    rows.forEach((r, i) => {
      r.id = siblingIds[i];
    });
  }
  const plan = planTierSync(existing, rows);
  const embedded: ReturnType<typeof buildTierEmbedded>[] = new Array(rows.length);

  for (const u of plan.updates) {
    await updateDoc(
      doc(db, 'ticket_tiers', u.id),
      tierEditableFields(u.fields, u.sortOrder, u.totalQuantity, u.available)
    );
    embedded[u.sortOrder] = buildTierEmbedded(u.fields, {
      id: u.id,
      quantity: u.totalQuantity,
      available: u.available,
    });
  }
  for (const ins of plan.inserts) {
    const ref = await addDoc(
      collection(db, 'ticket_tiers'),
      buildTierCollectionDoc(eventId, { ...ins.fields, quantity: String(ins.totalQuantity) }, ins.sortOrder)
    );
    embedded[ins.sortOrder] = buildTierEmbedded(ins.fields, {
      id: ref.id,
      quantity: ins.totalQuantity,
      available: ins.totalQuantity,
    });
  }
  for (const o of plan.orphans) {
    let referencing = 0;
    if (o.action === 'check_tickets') {
      // A 0 counter is not proof — the old replace-on-save reset counters.
      // Equality on event_id lets the tickets read rule prove ownership.
      try {
        const tix = await getDocs(
          query(
            collection(db, 'tickets'),
            where('event_id', '==', eventId),
            where('tier_id', '==', o.id),
            limit(1)
          )
        );
        referencing = tix.size;
      } catch (e) {
        // Can't prove it has no tickets: keep it (deactivated) rather than delete.
        console.warn('Ticket lookup for removed tier failed; deactivating instead', e);
        referencing = 1;
      }
    }
    if (resolveOrphan(o.soldQuantity, referencing) === 'delete') {
      await deleteDoc(doc(db, 'ticket_tiers', o.id));
    } else {
      // Every purchase route refuses is_active === false; `archived` keeps it
      // out of the editor so it isn't read back as a hidden tier.
      await updateDoc(doc(db, 'ticket_tiers', o.id), {
        is_active: false,
        archived: true,
        updated_at: serverTimestamp(),
      });
    }
  }

  return { before: existing, embedded };
}

/**
 * Build the embedded `ticket_tiers` array entry stored on the event doc. Mirrors
 * the collection doc's business fields so readers using the embedded copy see
 * the same sale + validity bounds.
 */
function buildTierEmbedded(
  tier: CreateEventData['ticket_tiers'][number],
  live?: { id: string; quantity: number; available: number }
) {
  return {
    // The tier doc id once it is known (edit saves), so readers can match a
    // ticket's tier_id against this array.
    ...(live ? { id: live.id } : {}),
    name: tier.name,
    price: parseFloat(tier.price) || 0,
    // Pay at the door: readers of the embedded array see what is owed on arrival.
    ...(parseFloat(tier.door_price || '') > 0 ? { door_price: parseFloat(tier.door_price as string) } : {}),
    quantity: live ? live.quantity : parseInt(tier.quantity) || 0,
    available: live ? live.available : parseInt(tier.quantity) || 0,
    description: tier.description || '',
    unlimited: tier.unlimited || false,
    sales_start: tier.sale_start ? tier.sale_start : null,
    sales_end: tier.sale_end ? tier.sale_end : null,
    valid_from: tier.valid_from ? tier.valid_from : null,
    valid_until: tier.valid_until ? tier.valid_until : null,
    is_active: !tier.hidden,
    max_per_order: maxPerOrderOf(tier),
    enable_waitlist: !!tier.waitlist,
  };
}

/** Per-tier order cap as the web stores it: a positive integer, or null. */
function maxPerOrderOf(tier: CreateEventData['ticket_tiers'][number]): number | null {
  const n = Math.floor(Number(tier.max_per_order));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Fields the web composer writes that mobile now writes too: the online flag,
 * the fee incidence, the lineup, and the event-level waitlist flag (kept as
 * "any tier has one" so older readers of the event-wide flag keep working).
 * Optional inputs are only written when the caller supplied them, so a caller
 * that never set them leaves an existing value alone.
 */
function webParityFields(eventData: CreateEventData) {
  // Add-ons are paid items too (lib/addOns): approval and family registration stay off.
  const paid = (!eventData.is_rsvp && hasPaidTier(eventData.ticket_tiers)) || (eventData.add_ons || []).length > 0;
  return {
    // Approval lists are for free events only; the rule refuses approval + paid.
    requires_approval: !paid && !!eventData.requires_approval,
    plus_ones_max: plusOnesSetting({ plus_ones_max: eventData.plus_ones_max }),
    // Draws: only when the composer sent them, so an older caller leaves them alone.
    ...(eventData.selection_mode !== undefined
      ? { selection_mode: eventData.selection_mode === 'draw' ? 'draw' : 'host' }
      : {}),
    ...(eventData.draw_confirm_hours !== undefined
      ? { draw_confirm_hours: drawConfirmHours({ draw_confirm_hours: eventData.draw_confirm_hours }) }
      : {}),
    ...(eventData.draw_show_count !== undefined ? { draw_show_count: eventData.draw_show_count !== false } : {}),
    // Family registration: free events only (not paid, not pay at the door).
    family_registration: !paid && eventData.pay_at_door !== true && !!eventData.family_registration,
    family_max: familyMax({ family_registration: true, family_max: eventData.family_max }),
    is_online: !!eventData.is_online,
    national_day: eventData.national_day || null,
    // Allow-listed again here (firestore.rules refuses unknown keys); left
    // alone when the caller never set it.
    ...(eventData.occasion !== undefined ? { occasion: parseOccasion(eventData.occasion) } : {}),
    enable_waitlist: eventData.ticket_tiers.some((t) => !!t.waitlist),
    ...(eventData.fee_incidence ? { fee_incidence: eventData.fee_incidence } : {}),
    // The refund policy (mobile/lib/refundPolicy.ts) and event-wide capacity;
    // firestore.rules check both. Only written when the composer sent them.
    ...(eventData.refund_policy !== undefined ? { refund_policy: eventData.refund_policy } : {}),
    ...(eventData.capacity_total !== undefined ? { capacity_total: eventData.capacity_total } : {}),
    ...(eventData.guestlist ? { guestlist: eventData.guestlist } : {}),
    // Venue details, cleaned to the shapes firestore.rules accepts; only when
    // the caller set them, so a caller that never did leaves them alone.
    ...(eventData.amenities !== undefined ||
    eventData.venue_setting !== undefined ||
    eventData.age_policy !== undefined ||
    eventData.dress_code !== undefined
      ? venueDetailsFields(venueDetailsOf(eventData), !!eventData.is_online)
      : {}),
    // The language(s) it is held in, cleaned to the codes firestore.rules
    // accepts; only when the caller set them.
    ...(eventData.languages !== undefined ? { languages: cleanEventLanguages(eventData.languages) } : {}),
    ...(eventData.registration_questions !== undefined
      ? { registration_questions: normalizeQuestions(eventData.registration_questions) }
      : {}),
    ...(eventData.ticket_names !== undefined
      ? { ticket_names: eventData.ticket_names === 'per_order' ? 'per_order' : 'per_ticket' }
      : {}),
    // Add-ons ride on the event doc; firestore.rules require add_ons_enabled with them.
    ...(eventData.add_ons !== undefined
      ? (() => {
          // A ticket not saved yet can't be referenced: its key is swapped for
          // the doc id once the tiers exist (lib/addOnDraft).
          const addOns = eventAddOns({ add_ons: stripDraftTierIds(eventData.add_ons || []) });
          return { add_ons: addOns, add_ons_enabled: addOns.length > 0 };
        })()
      : {}),
  };
}

/** `location` display string; an online event has no venue to name. */
function locationOf(eventData: CreateEventData): string {
  if (eventData.is_online) return '';
  return `${eventData.venue_name}, ${eventData.city}`;
}

/**
 * Explore/Discover visibility gate.
 *
 * Returns true when an event should appear in the public Discover list.
 * An event is hidden ONLY when `show_on_explore` is explicitly `false`.
 * A missing/undefined field is treated as VISIBLE so the many existing events
 * created before this field shipped are unaffected. Apply this in-memory AFTER
 * the Firestore query — never as a `where('show_on_explore','==',true)` clause,
 * which would silently drop every doc that lacks the field.
 */
export function isVisibleOnExplore(event: { show_on_explore?: boolean } | null | undefined): boolean {
  // `hidden_pending_review` is set server-side once enough distinct people have
  // reported the event (lib/moderation/reports.ts on the web side). It stays
  // published and linkable, but out of discovery until an admin reviews it.
  // Unlisted (lib/eventVisibility): link only, never in a public listing.
  return isPubliclyListed(event as any) && (event as any)?.hidden_pending_review !== true;
}

/**
 * Filter a fetched event list down to what's allowed on Explore/Discover.
 * Excludes only events with `show_on_explore === false` (missing = visible).
 *
 * NOTE: the public Discover/Home queries currently live in the screens
 * (mobile/screens/DiscoverScreen.tsx and mobile/screens/HomeScreen.tsx), which
 * are outside this module's ownership. Those screens should import and apply
 * this helper to the mapped results, e.g. `filterExploreEvents(eventsData)`,
 * right after `getDocs(...).docs.map(...)`. TODO(discovery): wire this into
 * DiscoverScreen/HomeScreen so the toggle takes effect end-to-end.
 */
export function filterExploreEvents<T extends { show_on_explore?: boolean }>(events: T[]): T[] {
  return events.filter(isVisibleOnExplore);
}

/**
 * Publish freshly created events through the server route, which runs the payout
 * gate. Called AFTER the ticket_tiers docs exist, because the gate decides
 * whether an event is paid by reading them.
 *
 * On failure the events simply stay drafts — nothing is rolled back, because a
 * draft is the correct resting state for an event that could not go live. The
 * thrown message says so, since "failed to create event" would be wrong: the
 * event exists and their work is safe.
 */
async function publishCreatedEvents(eventIds: string[]): Promise<void> {
  try {
    for (const id of eventIds) {
      await backendJson(`/api/events/${id}/publish`, {
        method: 'POST',
        body: JSON.stringify({ is_published: true }),
      });
    }
  } catch (error: any) {
    const draft: Error & { draftSaved?: boolean } = new Error(
      error?.message
        ? `Saved as a draft, but not published: ${error.message}`
        : 'Your event was saved as a draft but could not be published.'
    );
    // The event exists: the composer must close rather than invite a retry,
    // which would create a second copy (a whole second series if recurring).
    draft.draftSaved = true;
    throw draft;
  }
}

/**
 * Create a new event in Firestore
 */
export async function createEvent(
  organizerId: string,
  eventData: CreateEventData,
  options: SaveEventOptions = {}
): Promise<string> {
  const publish = options.publish !== false;
  try {
    // Denormalized organizer display name stamped on each event doc so cards can
    // render the organizer WITHOUT an extra profile read. The organization brand
    // name wins over the personal full name (falls back to it when unset). Read
    // from the SAFE public projection; best-effort (empty string on any failure).
    let organizerName = '';
    try {
      const profileSnap = await getDoc(doc(db, 'public_profiles', organizerId));
      if (profileSnap.exists()) {
        const p = profileSnap.data() as any;
        organizerName = String(p.organization_name || p.full_name || '').trim();
      }
    } catch (profileError) {
      console.error('Error loading organizer profile for organizer_name stamp:', profileError);
    }

    // Upload image to Firebase Storage if it's a local URI. A photo that can't
    // upload never blocks the event: it is created without it (never with the
    // phone-only file path) and the caller says so.
    let coverImageUrl: string | null | undefined = eventData.banner_image_url;
    if (isDeviceOnlyImageUri(eventData.banner_image_url)) {
      coverImageUrl = await uploadEventImageOrNull(organizerId, eventData.banner_image_url, options);
    }
    // The photo the flyer was cropped from: best effort, never blocks the save.
    const original = await resolvePosterOriginal(coverImageUrl, eventData.banner_original_url, eventData.banner_crop, (uri) =>
      uploadPosterOriginal(organizerId, uri)
    );

    // Parse the base dates/times. Recurring occurrences are shifted from these.
    const baseStartDatetime = parseDateTimeString(
      eventData.start_date,
      eventData.start_time,
      eventData.timezone
    );
    const baseEndDatetime = parseDateTimeString(
      eventData.end_date,
      eventData.end_time,
      eventData.timezone
    );

    // Calculate total capacity from ticket tiers
    const totalCapacity = eventData.ticket_tiers.reduce(
      (sum, tier) => sum + parseInt(tier.quantity || '0'),
      0
    );

    // Get the lowest ticket price for compatibility ("from" display only).
    const lowestPrice = Math.min(
      ...eventData.ticket_tiers.map(tier => parseFloat(tier.price) || 0)
    );
    // Explicit freeness flag. `lowestPrice` is 0 for ANY event carrying a free
    // tier, so it cannot answer "is this event free" once free and paid tiers
    // coexist — readers must use this instead (see lib/ticketPricing.ts).
    const hasPaidTiers = !eventData.is_rsvp && hasPaidTier(eventData.ticket_tiers);

    // ── Recurrence plan ──────────────────────────────────────────────────
    // A real cadence generates a list of occurrence start/end pairs one cadence
    // apart. Two modes when recurring:
    //  • "Until date": step forward, keeping every occurrence whose START falls
    //    on/before recurrence_end_date (inclusive), capped at MAX.
    //  • "Count" (default): recurrence_count total occurrences, clamped to MAX.
    // Anything else falls back to a single event (unchanged behavior).
    const cadence = eventData.recurrence && eventData.recurrence !== 'none'
      ? eventData.recurrence
      : null;

    const occurrences: Array<{ start: Date; end: Date }> = [];
    if (cadence) {
      const endDateStr = (eventData.recurrence_end_date || '').trim();
      if (endDateStr) {
        // Until-date mode. End-of-day so an occurrence ON the end date counts.
        const untilTime = new Date(`${endDateStr}T23:59:59`).getTime();
        for (let i = 0; i < MAX_RECURRENCE_COUNT; i++) {
          const start = shiftDateByRecurrence(baseStartDatetime, cadence, i, eventData.timezone);
          if (Number.isFinite(untilTime) && start.getTime() > untilTime) break;
          occurrences.push({ start, end: shiftDateByRecurrence(baseEndDatetime, cadence, i, eventData.timezone) });
        }
        // Guard against an end date before the base date: always keep occ 0.
        if (occurrences.length === 0) {
          occurrences.push({ start: baseStartDatetime, end: baseEndDatetime });
        }
      } else {
        // Count mode.
        const requestedCount = Math.round(eventData.recurrence_count || 1);
        const count = Math.max(1, Math.min(MAX_RECURRENCE_COUNT, requestedCount));
        for (let i = 0; i < count; i++) {
          occurrences.push({
            start: shiftDateByRecurrence(baseStartDatetime, cadence, i, eventData.timezone),
            end: shiftDateByRecurrence(baseEndDatetime, cadence, i, eventData.timezone),
          });
        }
      }
    } else {
      occurrences.push({ start: baseStartDatetime, end: baseEndDatetime });
    }

    const isRecurring = !!cadence && occurrences.length > 1;
    // One shared id ties every occurrence together as a series.
    const seriesId = isRecurring
      ? `series_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`
      : null;

    // Build one event doc + its ticket_tiers docs for a given occurrence.
    const createOccurrence = async (startDatetime: Date, endDatetime: Date): Promise<string> => {
      const eventDoc = {
        title: eventData.title,
        description: eventData.description,
        category: eventData.category,
        // Both field names for compatibility
        banner_image_url: coverImageUrl,
        // The template behind a "Make a poster" poster (null for an uploaded flyer).
        poster_template: (eventData as any).poster_template ?? null,
        // What "Adjust" re-frames from (firestore.rules: posterOriginalOk).
        banner_original_url: original.banner_original_url,
        banner_crop: original.banner_crop,
        cover_image_url: coverImageUrl,
        image_url: coverImageUrl,
        venue_name: eventData.venue_name,
        country: eventData.country || 'HT',
        department: eventData.department || '',
        city: eventData.city,
        commune: eventData.commune || '',
        address: eventData.address,
        location: locationOf(eventData),
        start_datetime: Timestamp.fromDate(startDatetime),
        end_datetime: Timestamp.fromDate(endDatetime),
        timezone: eventData.timezone,
        currency: eventData.currency,
        // Mirror the per-tier sale + validity windows into the event-doc array so
        // mobile readers that use this embedded copy see the same bounds as the
        // ticket_tiers collection docs. ISO strings stored as-is (or null).
        ticket_tiers: eventData.ticket_tiers.map((tier) => buildTierEmbedded(tier)),
        // Multiple field names for compatibility with web and mobile.
        // ticket_price is the LOWEST tier price — a "from" figure for display.
        // Never test it for freeness; use has_paid_tiers.
        ticket_price: lowestPrice,
        has_paid_tiers: hasPaidTiers,
        total_capacity: totalCapacity,
        total_tickets: totalCapacity,
        capacity: totalCapacity,
        tickets_sold: 0,
        tickets_available: totalCapacity,
        organizer_id: organizerId,
        // Who made it. organizer_id is the ORG (a team member creates events
        // for the org they act for: docs/specs/org-teams.md); this is the person.
        created_by: auth.currentUser?.uid || organizerId,
        // Denormalized organizer display name (org brand preferred). See above.
        organizer_name: organizerName,
        is_rsvp: eventData.is_rsvp || false,
        pay_at_door: eventData.pay_at_door === true,
        door_price_from: doorPriceFrom(eventData),
        // Advanced settings — default visible/on when the caller omits them.
        show_on_explore: eventData.show_on_explore !== false,
        video_url: eventData.video_url || '',
        poster_alt: cleanPosterAlt(eventData.poster_alt) || null,
        // Song. `null` (not '') when empty, matching the web composer and the
        // lib/data/events.ts field whitelist.
        spotify_url: eventData.spotify_url?.trim() || null,
        // Both fields, like the web composer: the three-state mode, plus the
        // legacy boolean for older readers (see lib/guestlistVisibility).
        guestlist_visibility: guestlistVisibilityFrom(eventData),
        show_guestlist: showGuestlistFor(guestlistVisibilityFrom(eventData)),
        show_going_count: guestlistVisibilityFrom(eventData) !== 'hidden' && eventData.show_going_count === true,
        // Organizer poster-theme override ('' = Auto). Resolvers fall back to the
        // deterministic pick when this is empty/invalid.
        theme_key: eventData.theme_key || '',
        // Password gate — public flag only. The secret lives hashed in the
        // private/access subdoc (written below), never on this doc.
        is_password_protected: !!eventData.is_password_protected,
        // Every event carries the flag public listings filter on
        // (firestore.rules, private events); a new event is public.
        is_private: false,
        ...webParityFields(eventData),
        // Always created as a DRAFT, matching the web composer. Publishing is a
        // separate, server-gated step (publishCreatedEvent below) so a paid event
        // can never go live without passing the payout gate — and so the
        // Firestore rule can refuse any client write that turns is_published on.
        is_published: false,
        status: 'draft',
        // Moderation defaults — every event must carry these or it goes invisible
        // to the admin events tabs (see event-moderation-data-model). Drafts too.
        rejected: false,
        reports_count: 0,
        // Recurrence metadata — only stamped on generated series occurrences so
        // the single-event path keeps its existing doc shape untouched.
        ...(isRecurring ? { recurrence: cadence, series_id: seriesId } : {}),
        created_at: serverTimestamp(),
        updated_at: serverTimestamp(),
      };

      // Add the event doc to Firestore
      // The kept original is best effort (lib/eventSave): never the reason a save fails.
      const docRef = await writeWithOriginalFallback((d) => addDoc(collection(db, 'events'), d), eventDoc);

      // Create separate ticket_tiers documents for each tier. Field shape (incl.
      // the sale + entry-validity windows) is shared via buildTierCollectionDoc.
      const tierPromises = eventData.ticket_tiers.map((tier, index) =>
        addDoc(collection(db, 'ticket_tiers'), buildTierCollectionDoc(docRef.id, tier, index))
      );

      const tierRefs = await Promise.all(tierPromises);

      // Add-ons limited to tickets that were new: point them at the new docs.
      if (hasDraftTierIds(eventData.add_ons)) {
        const map: Record<string, string> = {};
        eventData.ticket_tiers.forEach((tier, i) => {
          if (tier.key && tierRefs[i]) map[tier.key] = tierRefs[i].id;
        });
        const addOns = eventAddOns({ add_ons: remapAddOnTierIds(eventData.add_ons || [], map) });
        await updateDoc(docRef, { add_ons: addOns, add_ons_enabled: addOns.length > 0 });
      }

      // Password gate — if protected AND a non-empty code was provided, hash it
      // and write the private/access doc for THIS occurrence. Recurring series
      // get one hash doc per occurrence. Plaintext is never persisted.
      if (eventData.is_password_protected) {
        const codeHash = await hashAccessCode(eventData.access_code || '');
        if (codeHash) {
          await writeAccessHash(docRef.id, codeHash);
        }
      }

      return docRef.id;
    };

    // Non-recurring (single occurrence): exactly one event, same as before.
    if (!isRecurring) {
      const id = await createOccurrence(occurrences[0].start, occurrences[0].end);
      console.log('Event created successfully:', id);
      if (publish) await publishCreatedEvents([id]);
      return id;
    }

    // Recurring: create each planned occurrence in order.
    const createdIds: string[] = [];
    for (let i = 0; i < occurrences.length; i++) {
      createdIds.push(await createOccurrence(occurrences[i].start, occurrences[i].end));
    }

    console.log(`Recurring series ${seriesId} created: ${occurrences.length} events`);
    if (publish) await publishCreatedEvents(createdIds);
    // Keep the existing return contract: the FIRST occurrence's id.
    return createdIds[0] || '';
  } catch (error: any) {
    console.error('Error creating event:', error);
    if (error?.draftSaved) throw error;
    throw new Error('Failed to create event. Please try again.');
  }
}

/**
 * Once an event has sold (tickets_sold, the server's counter), its country and
 * currency are what the sales were made in: firestore.rules refuses to change
 * them, and payouts value each sale in that currency. The edit form defaults a
 * missing country to 'HT' and currency to 'USD', so without this an ordinary
 * edit of a sold event was refused (or, before the rule, silently relabelled).
 * Before any sale the organizer's choice stands.
 */
function withStoredMoneyFields(update: Record<string, any>, stored: any): Record<string, any> {
  if (!stored || Number(stored.tickets_sold || 0) <= 0) return update;
  const out: Record<string, any> = { ...update };
  for (const key of ['country', 'currency']) {
    if (stored[key] !== undefined && stored[key] !== null) out[key] = stored[key];
    else delete out[key];
  }
  return out;
}

/**
 * Update an existing event in Firestore
 */
export async function updateEvent(
  eventId: string,
  organizerId: string,
  eventData: CreateEventData,
  options: SaveEventOptions = {}
): Promise<void> {
  try {
    // A new flyer still on the phone is uploaded FIRST, and the save stops if
    // it can't be: an edit that swallowed the failure wrote the event with no
    // flyer at all and still said "Success" (Android, 2026-11-25).
    // A create still saves without it (lib/eventSave, the 2026-11-21 outage
    // rule is about not losing a NEW event); an edit loses nothing by waiting.
    const [coverImageUrl, uploadedOriginal] = await Promise.all([
      resolvePosterForUpdate(eventData.banner_image_url, (uri) => uploadEventImage(organizerId, uri)),
      // The photo the flyer was cropped from, uploaded beside it (best effort).
      resolvePosterOriginal(eventData.banner_image_url, eventData.banner_original_url, eventData.banner_crop, (uri) =>
        uploadPosterOriginal(organizerId, uri)
      ),
    ]);
    const original = coverImageUrl ? uploadedOriginal : { banner_original_url: null, banner_crop: null };

    // Parse dates and times into proper datetime
    const startDatetime = parseDateTimeString(
      eventData.start_date,
      eventData.start_time,
      eventData.timezone
    );
    const endDatetime = parseDateTimeString(
      eventData.end_date,
      eventData.end_time,
      eventData.timezone
    );

    // Calculate total capacity from ticket tiers
    const totalCapacity = eventData.ticket_tiers.reduce(
      (sum, tier) => sum + parseInt(tier.quantity || '0'),
      0
    );

    // Lowest tier price — "from" display only (see createEvent).
    const lowestPrice = Math.min(
      ...eventData.ticket_tiers.map(tier => parseFloat(tier.price) || 0)
    );
    const hasPaidTiers = !eventData.is_rsvp && hasPaidTier(eventData.ticket_tiers);

    // Tier docs first, so the embedded array below carries their ids and live
    // availability. Updated in place — see syncTierDocs.
    const { before: tierDocsBefore, embedded: embeddedTiers } = await syncTierDocs(
      eventId,
      eventData.ticket_tiers
    );
    // Add-ons limited to a ticket added in this edit: point them at its new doc.
    if (hasDraftTierIds(eventData.add_ons)) {
      const map: Record<string, string> = {};
      eventData.ticket_tiers.forEach((tier, i) => {
        const id = (embeddedTiers[i] as any)?.id;
        if (tier.key && id) map[tier.key] = id;
      });
      eventData = { ...eventData, add_ons: remapAddOnTierIds(eventData.add_ons || [], map) };
    }

    // Prepare update data
    const updateData = {
      title: eventData.title,
      description: eventData.description,
      category: eventData.category,
      banner_image_url: coverImageUrl,
        // The template behind a "Make a poster" poster (null for an uploaded flyer).
        poster_template: (eventData as any).poster_template ?? null,
        // What "Adjust" re-frames from (firestore.rules: posterOriginalOk).
        banner_original_url: original.banner_original_url,
        banner_crop: original.banner_crop,
      cover_image_url: coverImageUrl,
      image_url: coverImageUrl,
      venue_name: eventData.venue_name,
      country: eventData.country || 'HT',
      department: eventData.department || '',
      city: eventData.city,
      commune: eventData.commune || '',
      address: eventData.address,
      location: locationOf(eventData),
      start_datetime: Timestamp.fromDate(startDatetime),
      end_datetime: Timestamp.fromDate(endDatetime),
      timezone: eventData.timezone,
      currency: eventData.currency,
      // Mirror the per-tier sale + validity windows into the event-doc array
      // (see createEvent / buildTierEmbedded), now with doc ids + availability.
      ticket_tiers: embeddedTiers,
      ticket_price: lowestPrice,
      has_paid_tiers: hasPaidTiers,
      total_capacity: totalCapacity,
      total_tickets: totalCapacity,
      capacity: totalCapacity,
      is_rsvp: eventData.is_rsvp || false,
      pay_at_door: eventData.pay_at_door === true,
      door_price_from: doorPriceFrom(eventData),
      // Advanced settings — default visible/on when the caller omits them.
      show_on_explore: eventData.show_on_explore !== false,
      video_url: eventData.video_url || '',
      poster_alt: cleanPosterAlt(eventData.poster_alt) || null,
      // Song — cleared to null when the organizer removes it (see createEvent).
      spotify_url: eventData.spotify_url?.trim() || null,
      // Both fields — writing only the boolean left a web-set
      // guestlist_visibility in force, so a mobile "off" never took effect.
      guestlist_visibility: guestlistVisibilityFrom(eventData),
      show_guestlist: showGuestlistFor(guestlistVisibilityFrom(eventData)),
      show_going_count: guestlistVisibilityFrom(eventData) !== 'hidden' && eventData.show_going_count === true,
      // Organizer poster-theme override ('' = Auto); see createEvent.
      theme_key: eventData.theme_key || '',
      // Password gate flag. When toggled OFF this becomes false and the old
      // private/access hash is simply left in place (harmless — the gate is off).
      is_password_protected: !!eventData.is_password_protected,
      ...webParityFields(eventData),
      updated_at: serverTimestamp(),
      // Publication state is NOT written here. Turning it on has to pass the
      // payout gate, and the Firestore rule refuses a client write that does so
      // — it goes through the server route below instead.
    };

    // Update the event document — with the money-defining fields taken from
    // the STORED doc once it has sold (see withStoredMoneyFields).
    const eventRef = doc(db, 'events', eventId);
    const storedSnap = await getDoc(eventRef);
    const stored = storedSnap.exists() ? storedSnap.data() : null;
    const writeData: Record<string, any> = withStoredMoneyFields(updateData, stored);
    // A copy kept in sync from Eventbrite (web lib/import/eventbrite-sync): once
    // edited here, the sync only refreshes its time, link and publication.
    // firestore.rules lets a client set just this one flag.
    const imported = (stored as any)?.imported;
    if (imported?.source === 'eventbrite' && imported.locally_edited !== true) {
      writeData.imported = { ...imported, locally_edited: true };
    }
    // The kept original is best effort (lib/eventSave): never the reason a save fails.
    await writeWithOriginalFallback((d) => updateDoc(eventRef, d), writeData);

    // ── Apply edits to the whole series ────────────────────────────────────
    // When the caller opts in AND this event belongs to a series, propagate the
    // SAME field updates to every sibling occurrence — EXCEPT each occurrence's
    // own start/end datetimes and the series_id (siblings keep their own dates
    // and stay in the series). Each sibling's ticket_tiers are synced too, onto
    // its OWN tier docs, keeping its own ids and sold counts.
    // Capped so a runaway series can't fan out unbounded writes.
    // A newly typed access code, hashed once for this event and any siblings.
    const newCodeHash = eventData.is_password_protected
      ? await hashAccessCode(eventData.access_code || '')
      : '';
    if (options.applyToSeries) {
      const targetSnap = await getDoc(eventRef);
      const seriesId = targetSnap.exists() ? (targetSnap.data() as any)?.series_id : null;
      if (seriesId) {
        const siblingsSnap = await getDocs(
          // organizer_id too: firestore.rules allow an unfiltered read only of
          // the caller's own org's events (private events).
          query(
            collection(db, 'events'),
            where('series_id', '==', seriesId),
            where('organizer_id', '==', (targetSnap.data() as any)?.organizer_id || '')
          )
        );
        // Everything shared across the series: drop the per-occurrence datetimes.
        const { start_datetime, end_datetime, ...seriesShared } = updateData as any;
        let processed = 0;
        for (const sibling of siblingsSnap.docs) {
          if (sibling.id === eventId) continue;        // target already updated
          if (processed >= MAX_RECURRENCE_COUNT) break; // guard huge series
          processed += 1;
          // Sync this sibling's tier docs (matched by name / sort_order to the
          // edited event's tiers), then its doc with its OWN embedded array.
          const { embedded: sibEmbedded } = await syncTierDocs(
            sibling.id,
            eventData.ticket_tiers,
            tierDocsBefore
          );
          await updateDoc(
            sibling.ref,
            withStoredMoneyFields({ ...seriesShared, ticket_tiers: sibEmbedded }, sibling.data())
          );
          // The flag was just copied to the sibling, so the code must be too —
          // otherwise turning protection on for a series left every other
          // occurrence protected with no code at all (unpurchasable), and a
          // changed code only applied to this one (the web composer does both).
          if (newCodeHash) await writeAccessHash(sibling.id, newCodeHash);
        }
        console.log(`Series ${seriesId}: applied edits to ${processed} sibling event(s).`);
      }
    }

    // Password gate — only touch the private/access hash when the event is
    // protected AND a new non-empty code was typed. A blank code in protected
    // mode intentionally preserves the existing hash (organizer left it alone).
    // When toggled off we leave the stale hash untouched (flag is false above).
    if (newCodeHash) {
      await writeAccessHash(eventId, newCodeHash);
    }

    // Publication state, when the caller explicitly asked for it (the
    // publish-vs-draft sheet). Last, so the gate judges the edited event — its
    // tiers are already rewritten above, and the gate reads them to decide
    // whether this is a paid event. Unpublishing is never gated.
    if (options.publish !== undefined) {
      await backendJson(`/api/events/${eventId}/publish`, {
        method: 'POST',
        body: JSON.stringify({ is_published: options.publish }),
      });
    }

    console.log('Event updated successfully:', eventId);
  } catch (error: any) {
    console.error('Error updating event:', error);
    // Keep a gate refusal legible ("Reconnect Stripe…") instead of flattening
    // every failure into the same generic sentence.
    throw new Error(error?.message || 'Failed to update event. Please try again.');
  }
}

/**
 * Upload event banner image to Firebase Storage
 */
/**
 * Upload a lineup portrait picked on the device. Same bucket and owner-prefixed
 * filename as the poster (storage.rules requires the `{uid}_` prefix), so the
 * record carries a public https URL by the time the entry is saved.
 */
export async function uploadLineupPhoto(ownerUid: string, localUri: string): Promise<string> {
  return uploadEventImage(ownerUid, localUri);
}

/**
 * Upload a flyer picked on the device ahead of saving, so "Fill from flyer"
 * can hand the website a URL to read. The draft then keeps the https URL and
 * the save does not upload it again.
 */
export async function uploadEventFlyer(ownerUid: string, localUri: string): Promise<string> {
  return uploadEventImage(ownerUid, localUri);
}

/**
 * Upload the photo a flyer was cropped from (lib/posterOriginal) to
 * event-originals/{uid}/ (storage.rules: the uploader's own folder, images
 * under 10MB), under a new name each time.
 */
async function uploadPosterOriginal(organizerId: string, localUri: string): Promise<string> {
  const response = await fetch(localUri);
  const blob = await response.blob();
  const uploaderUid = auth.currentUser?.uid || organizerId;
  const name = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}.jpg`;
  const storageRef = ref(storage, `event-originals/${uploaderUid}/${name}`);
  const type = profileImageContentType(blob.type);
  await uploadBytes(storageRef, blob, { contentType: /^image\/(jpeg|png|webp)$/.test(type) ? type : 'image/jpeg' });
  return getDownloadURL(storageRef);
}

async function uploadEventImage(
  organizerId: string,
  localUri: string
): Promise<string> {
  try {
    const response = await fetch(localUri);
    const blob = await response.blob();
    
    // storage.rules only accept files named after the UPLOADER's uid. For a
    // team member acting for someone else's org that is their own uid, not
    // the org's (the image URL is what the event stores either way).
    const uploaderUid = auth.currentUser?.uid || organizerId;
    const filename = `${uploaderUid}_${Date.now()}.jpg`;
    const storageRef = ref(storage, `event-images/${filename}`);
    
    // The rule only takes image/(jpeg|png|webp|heic|heif|gif); an untyped RN
    // blob goes up as application/octet-stream and is refused.
    await uploadBytes(storageRef, blob, { contentType: profileImageContentType(blob.type) });
    const downloadUrl = await getDownloadURL(storageRef);
    
    return downloadUrl;
  } catch (error) {
    console.error('Error uploading event image:', error);
    throw new Error('Failed to upload event image');
  }
}

/**
 * Parse date and time strings into a Date object
 */
/**
 * The draft's date ("YYYY-MM-DD") and time ("7:00 PM") as an instant. They are
 * the VENUE's wall clock: with the event's zone they are read there, so a
 * Montréal organizer's 7:00 PM for a Port-au-Prince event is 7:00 PM in
 * Port-au-Prince (lib/zonedTime). Without a valid zone, the device's.
 */
function parseDateTimeString(dateStr: string, timeStr: string, zone?: string): Date {
  // dateStr format: YYYY-MM-DD
  // timeStr format: HH:MM AM/PM
  
  const match = timeStr.match(/(\d+):(\d+)\s*(AM|PM)/i);
  if (!match) {
    throw new Error('Invalid time format');
  }

  let hours = parseInt(match[1]);
  const minutes = parseInt(match[2]);
  const period = match[3].toUpperCase();

  // Convert to 24-hour format
  if (period === 'PM' && hours !== 12) {
    hours += 12;
  } else if (period === 'AM' && hours === 12) {
    hours = 0;
  }

  if (zone && isValidZone(zone)) {
    const zoned = fromZonedParts(dateStr, `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`, zone);
    if (zoned) return zoned;
  }
  const date = new Date(`${dateStr}T00:00:00`);
  date.setHours(hours, minutes, 0, 0);
  
  return date;
}

/**
 * Toggle event publication status (pause/resume ticket sales).
 *
 * Goes through the web publish route rather than writing is_published straight
 * to Firestore. Firestore rules leave that field client-mutable so organizers
 * can legitimately toggle publish, which means a direct write also skipped every
 * pre-publish check — an organizer could resume sales on a paid US/CA/FR event
 * whose Stripe account can no longer accept charges, and the failure would only
 * surface to the buyer at checkout. The route enforces the gate and hands back a
 * message worth showing; resuming is exactly when it needs re-checking.
 *
 * Unpublishing is never gated, so pausing still works regardless of payout state.
 */
export async function toggleEventPublication(
  eventId: string,
  isPublished: boolean
): Promise<void> {
  try {
    console.log(`Toggling event ${eventId} publication to:`, isPublished);
    await backendJson(`/api/events/${eventId}/publish`, {
      method: 'POST',
      body: JSON.stringify({ is_published: isPublished }),
    });
    console.log(`Event ${isPublished ? 'published' : 'unpublished'} successfully. Status set to: ${isPublished ? 'published' : 'draft'}`);
  } catch (error: any) {
    console.error('Error toggling event publication:', error);
    // Preserve the server's explanation (e.g. "Reconnect Stripe in Payout
    // settings...") — the caller shows error.message directly — and its
    // machine-readable `code` and body, so the caller can offer the fix
    // (lib/publishFix).
    const err = new Error(error?.payload?.error || error?.message || 'Failed to update event status') as Error & {
      code?: string;
      status?: number;
      payload?: any;
    };
    err.code = error?.code;
    err.status = error?.status;
    err.payload = error?.payload;
    throw err;
  }
}

/**
 * Cancel an event
 */
export type CancelEventOutcome = {
  /** The event was already cancelled; this call only resumed the refund sweep. */
  alreadyCancelled: boolean
  /** Tickets already refunded, pending or in flight — left untouched. */
  alreadyHandled: number
  ticketsAffected: number
  refundsSucceeded: number
  refundsQueuedManual: number
  refundsFailed: number
  freeTicketsVoided: number
}

/**
 * Cancelling goes through the SERVER, not a client Firestore write.
 *
 * The old client write flipped a status and left everything else standing:
 * tickets stayed valid, buyers were never told, and the takings stayed
 * withdrawable. Refunds, the payout freeze and buyer notifications can only be
 * done with admin credentials, so the API owns the whole operation and reports
 * back what it did.
 */
export async function cancelEvent(eventId: string, reason?: string): Promise<CancelEventOutcome> {
  return await backendJson<CancelEventOutcome>(`/api/events/${eventId}/cancel`, {
    method: 'POST',
    body: JSON.stringify({ reason: reason || null }),
  });
}

/**
 * Delete a DRAFT that never sold (lib/draftDelete). The server checks every
 * trace of a sale, removes the event and what it owns, and refuses anything
 * published (those have Cancel), cancelled, or with tickets, printed batches,
 * door-team requests, orders, holds or payments; its message is thrown.
 * Clients may not delete events directly (firestore.rules).
 */
export async function deleteEvent(eventId: string): Promise<void> {
  await backendJson(`/api/events/${encodeURIComponent(eventId)}/delete-draft`, { method: 'POST' });
}

/** May this draft be deleted, and if not, why (server-checked). Null when unknown. */
export async function getDraftDeleteStatus(
  eventId: string
): Promise<{ deletable: boolean; code: DraftDeleteBlock | null } | null> {
  try {
    const res = await backendJson<{ deletable?: boolean; code?: DraftDeleteBlock | null }>(
      `/api/events/${encodeURIComponent(eventId)}/delete-draft`
    );
    return { deletable: res?.deletable === true, code: res?.code ?? null };
  } catch {
    return null;
  }
}
