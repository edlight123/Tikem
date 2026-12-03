/**
 * What may be sent, to whom, and at what hour.
 *
 * Pure logic on purpose: no Firestore, no network. The decision to send is the
 * part worth testing, so it lives apart from the code that does the sending.
 *
 * The distinction that runs through this file is TRANSACTIONAL vs DISCRETIONARY.
 * A ticket confirmation or an event starting in 30 minutes is something the user
 * asked for by buying a ticket — it goes out at 3am if that is when it is due.
 * "An event near you is filling fast" is something WE want to say, and it obeys
 * quiet hours, per-category opt-outs, and frequency caps. Blurring the two is how
 * an app teaches people to turn notifications off, after which the transactional
 * ones stop arriving too.
 */
import { readUserNotifyPref } from './userPreferences'

export type NotificationCategory =
  | 'purchase' // your ticket is confirmed
  | 'reminder' // your event starts soon
  | 'event_change' // time/venue changed
  | 'payout' // your withdrawal was paid / failed / is being confirmed — your own money
  | 'filling_fast' // an event you follow is nearly sold out
  | 'saved_event' // an event you saved (no ticket yet) is coming up
  | 'discovery' // new events in your city
  | 'organizer_sale' // you sold a ticket
  | 'organizer_milestone' // 50% sold, sold out
  | 'organizer_nudge' // sales are slow, here is your promoter link
  | 'organizer_season' // an occasion is three weeks out: make your poster (lib/notifications/seasonNudge)
  | 'national_day' // a short note on a Haitian holiday (lib/nationalDays)
  | 'organizer_daily_views' // your upcoming event got N views yesterday (at most once a day)
  | 'friend_invite' // a connection invited you to an event / joined from your invite (lib/invites)
  | 'friend_request' // someone asked to connect, or accepted your request (lib/social/friend-push)
  | 'organizer_follow' // an organizer you follow published a new event (app/api/events/[id]/publish)
  | 'organizer_broadcast' // an organizer's message to its ticket holders (lib/events/attendee-broadcast)
  | 'event_feedback' // the morning after: "how was it?" (checked-in attendees only)
  | 'organizer_recap' // the morning after: your event's recap
  | 'weekend_digest' // Thursday evening: this weekend's events in your city (lib/notifications/weekly-digest)

const TRANSACTIONAL: ReadonlySet<NotificationCategory> = new Set([
  'purchase',
  'reminder',
  'event_change',
  'payout',
])

export function isTransactional(category: NotificationCategory): boolean {
  return TRANSACTIONAL.has(category)
}

/**
 * The user field each category reads. Absent field means opted in — existing
 * users never chose these, and defaulting them to off would ship a feature
 * nobody receives. The exception is discovery / weekend_digest for people in
 * Canada or France, where they are opt-in (userPreferences CONSENT_MARKETS).
 */
const PREFERENCE_FIELD: Record<NotificationCategory, string | null> = {
  // TRANSACTIONAL, no switch: a ticket, a reminder for an event the person
  // holds a ticket to, and a change or cancellation of that event ALWAYS
  // reach them (the app has always listed these as "always on"). The old
  // notify_ticket_purchase / notify_event_updates switches no longer silence
  // them; notify_reminders now only governs the saved-event nudges below.
  purchase: null,
  reminder: null,
  event_change: null,
  // No opt-out: a payout outcome is about the recipient's own money.
  payout: null,
  filling_fast: 'notify_filling_fast',
  // A nudge about an event the person saved; they turn it off with reminders.
  saved_event: 'notify_reminders',
  discovery: 'notify_discovery',
  organizer_sale: 'notify_ticket_purchase',
  organizer_milestone: 'notify_organizer_milestones',
  organizer_nudge: 'notify_organizer_nudges',
  // Its own switch: a promotional note, opt-in in Canada and France.
  organizer_season: 'notify_organizer_season',
  national_day: 'notify_national_day',
  organizer_daily_views: 'notify_organizer_daily_views',
  friend_invite: 'notify_friend_invites',
  // Friend requests and acceptances share the friends switch.
  friend_request: 'notify_friend_invites',
  // News from organizers the person follows: its own switch (on by default:
  // following is the express request, in every market).
  organizer_follow: 'notify_followed_organizers',
  // An organizer's update to people holding tickets: its own switch, on by
  // default (buying the ticket is the relationship). Email + push only; the
  // in-app copy always lands, and a date / venue / cancellation notice is
  // event_change (transactional), never this.
  organizer_broadcast: 'notify_organizer_messages',
  // "How was it?" is part of the event's own lifecycle: off with reminders.
  event_feedback: 'notify_reminders',
  organizer_recap: 'notify_organizer_milestones',
  // Its own switch, beside "events near you" (notify_discovery).
  weekend_digest: 'notify_weekend_digest',
}

export function isCategoryEnabled(
  user: Record<string, any> | null | undefined,
  category: NotificationCategory
): boolean {
  const field = PREFERENCE_FIELD[category]
  if (!field) return true
  // Top-level field, then the old web card's nested `notify.reminders` /
  // `notify.updates` (lib/notifications/userPreferences.ts), then on.
  return readUserNotifyPref(user, field)
}

/** Quiet hours in the recipient's local time: nothing discretionary 21:00–08:59. */
export const QUIET_HOURS_START = 21
export const QUIET_HOURS_END = 9

/**
 * Default timezone per market. Deliberately coarse — this decides whether to
 * delay a marketing push by a few hours, not anything that must be exact. The US
 * and Canada span many zones; their largest audience city is the better guess
 * than UTC, which would put quiet hours in the middle of the afternoon.
 */
const COUNTRY_TIMEZONE: Record<string, string> = {
  HT: 'America/Port-au-Prince',
  US: 'America/New_York',
  CA: 'America/Toronto',
  FR: 'Europe/Paris',
}

/** The market's default timezone, or null when the country is unknown. */
export function marketTimezone(countryCode?: string | null): string | null {
  return COUNTRY_TIMEZONE[String(countryCode || '').toUpperCase()] || null
}

export function localHour(now: Date, countryCode?: string | null): number {
  const tz = COUNTRY_TIMEZONE[String(countryCode || '').toUpperCase()]
  if (!tz) {
    // Unknown market: assume the Haiti/US-Eastern band both main audiences sit
    // in rather than UTC, which would silence the entire afternoon.
    return new Date(now.getTime() - 5 * 60 * 60 * 1000).getUTCHours()
  }
  try {
    const hour = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: 'numeric',
      hour12: false,
    }).format(now)
    return Number(hour) % 24
  } catch {
    return new Date(now.getTime() - 5 * 60 * 60 * 1000).getUTCHours()
  }
}

export function isQuietHour(hour: number): boolean {
  return hour >= QUIET_HOURS_START || hour < QUIET_HOURS_END
}

export interface SendDecision {
  send: boolean
  reason: 'ok' | 'category_disabled' | 'quiet_hours' | 'capped'
}

/**
 * The single gate every discretionary notification passes through.
 *
 * `sentRecently` is the caller's answer to "have we already said this to this
 * person about this thing" — the frequency cap lives with whoever owns the
 * record, but the decision to honour it lives here.
 */
export function decideSend(params: {
  user: Record<string, any> | null | undefined
  category: NotificationCategory
  now?: Date
  sentRecently?: boolean
}): SendDecision {
  const { user, category, now = new Date(), sentRecently = false } = params

  if (!isCategoryEnabled(user, category)) {
    return { send: false, reason: 'category_disabled' }
  }

  // Transactional notifications ignore quiet hours and caps by design: the user
  // bought something, and a reminder that arrives the morning after the event is
  // worse than one that arrives late at night.
  if (isTransactional(category)) return { send: true, reason: 'ok' }

  if (sentRecently) return { send: false, reason: 'capped' }

  if (isQuietHour(localHour(now, user?.last_seen_country))) {
    return { send: false, reason: 'quiet_hours' }
  }

  return { send: true, reason: 'ok' }
}
