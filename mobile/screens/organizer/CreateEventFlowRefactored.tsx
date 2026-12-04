/**
 * CreateEventFlow — POSH flyer-first single-canvas create/edit flow.
 *
 * Architecture:
 * - Single source of truth: eventDraft state.
 * - Create mode opens a two-tile entry chooser (Sell tickets vs free RSVP),
 *   then drops into ONE scrolling canvas. Edit mode goes straight to the canvas.
 * - No numbered stepper: the flyer hero + borderless inline fields ARE the form
 *   and the preview at once (POSH IMG_1843/1847/1848/1849).
 * - Inline per-field validation (red placeholder + red divider). A confirmation
 *   sheet gates publishing in create mode, with a save-as-draft escape hatch.
 */

import { BONUS_ENTRIES_MAX, DRAW_CONFIRM_HOURS_DEFAULT, DRAW_CONFIRM_HOURS_OPTIONS, drawConfirmHours } from '../../lib/draws';
import { familyMax } from '../../lib/family';
import { TIER_SETS, isUntouchedDraft, tierNameFor, tierSetLabel, type TierSet } from '../../lib/ticketTypes';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  View,
  Animated,
  Text,
  TextInput,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Platform,
  Keyboard,
  SafeAreaView,
  ActivityIndicator,
  Modal,
  Switch,
  KeyboardTypeOptions,
  Image as RNImage,
} from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { useSwipeToClose } from '../../hooks/useSwipeToClose';
import { useAppAlert } from '../../components/AppAlert';
import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import FlyerLibrarySheet, { SelectedFlyer } from '../../components/FlyerLibrarySheet';
import { useImageCrop } from '../../components/ImageCropModal';
import { POSTER_ASPECT } from '../../lib/imageCrop';
import { pairedOriginal, posterAdjustSource, reusableOriginal, type StoredCrop } from '../../lib/posterOriginal';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useNavigation, useRoute, RouteProp } from '@react-navigation/native';
import DateTimeField from '../../components/organizer/DateTimeField';
import { defaultEndFor, endNotAfterStart, nextEndOnStartChange } from '../../lib/dateTimeDefaults';
import { startMovedIntoPast } from '../../lib/startInPast';
import { newDraftTierKey } from '../../lib/addOnDraft';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../../contexts/ThemeContext';
import { useAuth } from '../../contexts/AuthContext';
import { useActiveOrg } from '../../lib/activeOrg';
import { useI18n } from '../../contexts/I18nContext';
import GuestlistVisibilityPicker from '../../components/GuestlistVisibilityPicker';
import { guestlistVisibilityFrom, type GuestlistVisibility } from '../../lib/guestlistVisibility';
import { createEvent, updateEvent, uploadEventFlyer, SaveEventOptions } from '../../lib/api/events';
import {
  AGE_POLICIES,
  DRESS_CODE_MAX,
  VENUE_ACCESSIBILITY,
  VENUE_FACILITIES,
  VENUE_SETTINGS,
  amenityKeysOf,
  venueDetailsCount,
  venueDetailsOf,
} from '../../lib/venueDetails';
import { flyerDraftPatch, type FlyerRead } from '../../lib/flyerFill';
import { isDeviceOnlyImageUri } from '../../lib/localImageUri';
import { nationalDayForEventDate, nationalDayName } from '../../lib/nationalDays';
import { OCCASION_KEYS, ideaById, ideaDate, ideaText, occasionByKey, occasionName, parseOccasion, suggestOccasion } from '../../lib/occasions';
import { EVENT_LANGUAGES, cleanEventLanguages, eventLanguageLabel } from '../../lib/eventLanguages';
import OccasionIcon from '../../components/OccasionIcon';
import { createSingleFlight, isPermissionDenied, saveThenLeave } from '../../lib/eventSave';
import { useHoldUpdateReload } from '../../lib/otaUpdates';
import { getEventById } from '../../lib/api/organizer';
import { db } from '../../config/firebase';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { isLiveTier, isQuantityBelowSold, soldQuantityOf } from '../../lib/tierReconcile';
import { RADIUS } from '../../config/brand';
import { COUNTRIES, CITIES_BY_COUNTRY } from '../../types/filters';
import { getDeviceLocationInfo } from '../../utils/deviceLocation';
import {
  HAITI_DEPARTMENTS,
  citiesForDepartment,
  communesForCity,
  departmentForCity,
} from '../../data/haitiGeo';
import WhitePillCTA from '../../components/WhitePillCTA';
import SpotifySongPicker from '../../components/SpotifySongPicker';
import RichTextEditor from '../../components/RichTextEditor';
import { font, radius, withAlpha } from '../../theme/tokens';
import { POSTER_THEME_KEYS, resolvePosterTheme } from '../../lib/posterGradient';
import {
  isComingSoon,
  countryName,
  currenciesForCountry,
  defaultCurrencyForCountry,
  normalizeSupportedCountry,
  providerForCountry,
  countrySupport,
  isPaidAllowed,
} from '../../lib/countrySupport';
import { orderCountriesByMarkets, useDeclaredMarkets } from '../../lib/organizerMarkets';
import { API_BASE_URL, backendFetch, backendJson } from '../../lib/api/backend';
import { useAppMode } from '../../contexts/AppModeContext';
import StatusChip from '../../components/StatusChip';
import FeeIncidenceCard from '../../components/organizer/FeeIncidenceCard';
import RefundCapacityCard from '../../components/organizer/RefundCapacityCard';
import { DEFAULT_REFUND_POLICY, draftFromPolicy, normalizeRefundPolicy, policyFromDraft, refundPolicySnapshot, type RefundPolicyDraft } from '../../lib/refundPolicy';
import { capacityTotalOf, validateCapacityTotal } from '../../lib/capacityTotal';
import LineupEditor from '../../components/organizer/LineupEditor';
import MirrorBallDropzone from '../../components/organizer/MirrorBallDropzone';
import { POSTER_ALT_MAX } from '../../lib/posterAlt';
import PosterTemplateSheet, {
  holidaySpec,
  loadHolidayTemplates,
  makePoster,
  posterQuery,
  type PosterFacts,
  type PosterSpec,
} from '../../components/organizer/PosterTemplateSheet';
import AddOnsEditor from '../../components/organizer/AddOnsEditor';
import RegistrationQuestionsEditor from '../../components/organizer/RegistrationQuestionsEditor';
import { normalizeQuestions, type RegistrationQuestion } from '../../lib/registrationQuestions';
import { eventAddOns, type EventAddOn } from '../../lib/addOns';
import { incidenceForEvent, type FeeIncidence } from '../../lib/buyerPricing';
import { isBelowMinPaidPrice, minPaidPriceFor } from '../../lib/minPaidPrice';
import { lineupFromEvent, lineupEntryToRecord, type LineupEntry } from '../../lib/lineup';
import { AFTER_ALERT_MS } from '../../lib/moderationActions';
import { allowedPlusOnes, plusOnesSetting } from '../../lib/attendRequests';
import { MAX_FREE_TICKETS_PER_PERSON } from '../../lib/ticketPricing';
import { composerModeOf, isRsvpEvent, resolveEventTimezone, rsvpCapacityFrom, tierDescriptionFrom, tierEditorPrice, type ComposerMode } from '../../lib/composerFields';
import { Skeleton } from '../../components/Skeleton';
import { fromWallClockCarrier, isValidZone, toWallClockCarrier, toZonedParts } from '../../lib/zonedTime';
import { hhmmTo12 } from '../../lib/eventClock';
import { zoneForPlace } from '../../lib/composerFields';

type RouteParams = {
  CreateEvent: undefined;
  EditEvent: { eventId: string };
};

// Per-field inline validation errors, keyed by field name.
export type FieldErrors = Record<string, string>;

// Unlimited tiers have no real cap; store a large sentinel so downstream
// availability logic (tickets_available, sold-out checks) keeps working.
const UNLIMITED_SENTINEL = '1000000';

// Event draft shape - single source of truth
/** AsyncStorage prefix for Create Event drafts; cleared on sign-out (AuthContext). */
export const EVENT_DRAFT_PREFIX = 'tikem_event_draft_';

/** A draft as it is written to the phone: never the plaintext access code. */
function stripDraftSecrets<T extends { access_code?: string }>(draft: T): T {
  return { ...draft, access_code: '' };
}

export interface EventDraft {
  // Basics
  title: string;
  description: string;
  category: string;
  banner_image_url: string;
  /**
   * The photo the flyer was cropped from, the framing, and the flyer they
   * belong to (lib/posterOriginal). Once banner_image_url is anything else (a
   * library pick, a template) they no longer apply and are not saved.
   */
  banner_original_url?: string | null;
  banner_crop?: StoredCrop | null;
  banner_original_for?: string | null;
  /** The template behind a "Make a poster" poster, redrawn on save. */
  poster_template?: PosterSpec | null;

  // Location
  venue_name: string;
  country?: string;
  department: string;   // Haiti département (cascade parent of city)
  city: string;
  commune: string;
  address: string;

  // Schedule - local times
  start_date: string;      // YYYY-MM-DD
  start_time: string;      // HH:MM AM/PM
  end_date: string;        // YYYY-MM-DD
  end_time: string;        // HH:MM AM/PM
  timezone: string;        // America/Port-au-Prince

  // Tickets
  ticket_tiers: Array<{
    // The `ticket_tiers` doc this tier was loaded from (edit mode). Saving
    // updates that doc in place, so its sold count and every ticket's tier_id
    // survive. Absent for a tier added in this session (or a duplicate).
    id?: string;
    // Local key of a tier not saved yet, so an add-on can be limited to it
    // before the event is saved (lib/addOnDraft). Never written.
    key?: string;
    // Already sold against `id` — the floor for `quantity`. Read-only.
    sold_quantity?: number;
    name: string;
    price: string;
    quantity: string;
    description: string;
    unlimited: boolean;
    // Optional per-tier sale window. ISO 8601 datetime strings; '' / undefined
    // = no bound. Empty by default (tier purchasable whenever the event is live).
    sale_start?: string;
    sale_end?: string;
    // Optional per-tier ENTRY-admission window (distinct from the sale window
    // above). ISO 8601 datetime strings; '' / undefined = admits anytime. Read
    // by the scan/ticket layer to gate check-in ("Not valid yet" / "Expired").
    valid_from?: string;
    valid_until?: string;
    // Per-tier options, same Firestore fields as the web composer:
    // max_per_order (number | null), is_active (hidden = false), enable_waitlist.
    // '' / undefined max = no per-tier cap.
    max_per_order?: string;
    hidden?: boolean;
    waitlist?: boolean;
  }>;
  currency: string;

  // Online event (`is_online`). Venue, address and city are blanked on save,
  // as the web composer does.
  is_online: boolean;

  // Who pays the service fee (`fee_incidence`). '' = not chosen, which means
  // the country default (feeIncidenceForCountry) — resolved and stamped on save.
  fee_incidence: FeeIncidence | '';
  /** The refund policy as typed (mobile/lib/refundPolicy.ts); saved as `refund_policy`. */
  refund_draft: RefundPolicyDraft;
  /** Event-wide capacity across ticket types as typed; '' = no cap (`capacity_total`). */
  capacity_total: string;

  // The lineup — artists/hosts/DJs/guests, stored on the doc as `guestlist`.
  lineup: LineupEntry[];

  // Add-ons (lib/addOns): paid extras sold with tickets, stored on the event
  // doc as `add_ons` (+ `add_ons_enabled`). They make the event paid for every gate.
  add_ons: EventAddOn[];

  // Registration questions (lib/registrationQuestions): asked at checkout,
  // stored on the event doc as `registration_questions`.
  registration_questions: RegistrationQuestion[];
  /** A name on every ticket (default) or one per order (events.ticket_names). */
  ticket_names: 'per_ticket' | 'per_order';

  // Free RSVP path — no paid tiers, a single attendance cap instead.
  is_rsvp: boolean;
  /** Pay at the door (lib/payAtDoor): tiers save at price 0 with the amount as door_price. */
  pay_at_door: boolean;
  capacity: string;

  // Advanced settings (POSH secondary sections).
  show_on_explore: boolean;   // false = share-by-link only, hidden from Discover
  video_url: string;          // optional promo video link
  poster_alt: string;         // "Describe the flyer" (lib/posterAlt), optional
  // Spotify track URL (https://open.spotify.com/track/{id}) — rendered as the
  // official embed on the event page. Picked via song search, or pasted when
  // the search route has no credentials.
  spotify_url: string;
  // How the guest list shows on the event page: faces / count / hidden. Same
  // three states the web composer writes (see lib/guestlistVisibility).
  guestlist_visibility: GuestlistVisibility;
  // "Show how many are going": the count prints whatever the capacity.
  show_going_count: boolean;

  // The national day it is tagged for (lib/nationalDays eventTag), '' = none.
  // Offered only while the start date is near a day; see the toggle.
  national_day: string;

  // The occasion it belongs to (lib/occasions key), '' = none.
  occasion: string;

  // The language(s) it is held in (lib/eventLanguages codes), [] = not said.
  languages: string[];

  // Poster-theme override. '' = Auto (deterministic pick from seed/category);
  // a valid PosterThemeKey pins the poster gradient for this event everywhere.
  theme_key: string;

  // Recurring events (create-only). When recurrence !== 'none' the create flow
  // generates `recurrence_count` independent occurrences one cadence apart, all
  // sharing a series_id. Ignored/hidden in edit mode.
  recurrence: 'none' | 'daily' | 'weekly' | 'monthly';
  recurrence_count: number;   // TOTAL occurrences incl. the first; clamp 2–52
  // Alternative to recurrence_count: repeat UNTIL this date (ISO YYYY-MM-DD)
  // instead of by count. '' = use count. Only one mode is active at a time.
  recurrence_end_date: string;

  // Password gate. When on, attendees must enter access_code (verified server-
  // side) before buying. access_code is transient plaintext — it is hashed into
  // the private/access subdoc on save and never read back (blank in edit mode).
  is_password_protected: boolean;
  access_code: string;

  // Approval list + plus-ones (docs/specs/approval-lists-and-plus-ones.md).
  // FREE events only: turned off whenever a tier costs money.
  requires_approval: boolean;
  plus_ones_max: number;
  // Draws (mobile/lib/draws.ts): the list is filled by a random draw. The
  // entries-close time is set on the web; the app never writes it.
  selection_mode: 'host' | 'draw';
  draw_confirm_hours: number;
  draw_show_count: boolean;

  // Venue details (lib/venueDetails), all optional: access, setting, age, dress code.
  amenities: string[];
  venue_setting: string | null;
  age_policy: string | null;
  dress_code: string | null;
  /** Family registration (lib/family): one person registers up to family_max people. */
  family_registration: boolean;
  family_max: number;
}

const CATEGORIES = [
  'Music', 'Sports', 'Arts', 'Business', 'Food & Drink',
  'Community', 'Education', 'Tech', 'Health', 'Other',
];

// Recurring-event cadence options for the "Repeats" selector (create-only).
const RECURRENCE_OPTIONS: Array<{ value: EventDraft['recurrence']; labelKey: string }> = [
  { value: 'none', labelKey: 'organizerCreateEventFlow.canvas.repeatNever' },
  { value: 'daily', labelKey: 'organizerCreateEventFlow.canvas.repeatDaily' },
  { value: 'weekly', labelKey: 'organizerCreateEventFlow.canvas.repeatWeekly' },
  { value: 'monthly', labelKey: 'organizerCreateEventFlow.canvas.repeatMonthly' },
];

const CATEGORY_LABEL_KEYS: Record<string, string> = {
  Music: 'organizerCreateEvent.categories.music',
  Sports: 'organizerCreateEvent.categories.sports',
  Arts: 'organizerCreateEvent.categories.arts',
  Business: 'organizerCreateEvent.categories.business',
  'Food & Drink': 'organizerCreateEvent.categories.foodDrink',
  Community: 'organizerCreateEvent.categories.community',
  Education: 'organizerCreateEvent.categories.education',
  Tech: 'organizerCreateEvent.categories.tech',
  Health: 'organizerCreateEvent.categories.health',
  Other: 'organizerCreateEvent.categories.other',
};

// ── Borderless inline field (POSH IMG_1848/1849) ──────────────────────────
// Module-level so it doesn't remount every keystroke (which would drop focus).
// Transparent, no box: the label doubles as the placeholder, a hairline divider
// sits below. On error the placeholder + divider tint red (POSH required look).
type Colors = ReturnType<typeof useTheme>['colors'];

function InlineTextRow({
  colors,
  placeholder,
  value,
  onChangeText,
  error,
  multiline,
  compact,
  keyboardType,
  maxLength,
  onFocus,
  autoCapitalize,
  // AutoFill is off by default: iOS was popping the password-manager "AutoFill"
  // bubble over free-text fields like Venue. Callers can override per-field.
  autoComplete = 'off',
  textContentType = 'none',
  autoCorrect = false,
}: {
  colors: Colors;
  placeholder: string;
  value: string;
  onChangeText: (t: string) => void;
  error?: boolean;
  multiline?: boolean;
  /** Multiline that starts one line tall (a short note), not a 96pt box. */
  compact?: boolean;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  onFocus?: () => void;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoComplete?: React.ComponentProps<typeof TextInput>['autoComplete'];
  textContentType?: React.ComponentProps<typeof TextInput>['textContentType'];
  autoCorrect?: boolean;
}) {
  return (
    <View style={[inline.row, { borderBottomColor: error ? colors.error : colors.border }]}>
      <TextInput
        style={[
          multiline ? (compact ? inline.multilineCompact : inline.multiline) : inline.input,
          { color: colors.text },
        ]}
        placeholder={placeholder}
        accessibilityLabel={placeholder.replace(/\s*\*$/, '')}
        placeholderTextColor={error ? colors.error : colors.textSecondary}
        selectionColor={colors.primary}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        multiline={!!multiline}
        keyboardType={keyboardType}
        maxLength={maxLength}
        autoCapitalize={autoCapitalize}
        autoComplete={autoComplete}
        textContentType={textContentType}
        autoCorrect={autoCorrect}
        textAlignVertical={multiline ? 'top' : 'center'}
      />
    </View>
  );
}

// A borderless inline row that opens the date + time pickers. Left cell = date,
// right cell = time, so both halves of Start/End are reachable in one row.
function InlineDateTimeRow({
  colors,
  label,
  dateText,
  timeText,
  timePlaceholder,
  datePlaceholder,
  onPressDate,
  onPressTime,
  error,
}: {
  colors: Colors;
  label: string;
  dateText: string;
  timeText: string;
  timePlaceholder: string;
  datePlaceholder?: string;
  onPressDate: () => void;
  onPressTime: () => void;
  error?: boolean;
}) {
  const hasDate = !!dateText;
  // The label always shows on the left, the date and time on the right (owner:
  // "fix the positioning" — a set end date used to replace its label, so
  // "Sales end" read as an unlabeled date under a "Sales start" placeholder).
  const cleanLabel = label.replace(/\s*\*$/, '');
  return (
    <View style={[inline.row, inline.rowInner, { borderBottomColor: error ? colors.error : colors.border }]}>
      <Text style={[inline.rowLabel, { color: error ? colors.error : colors.textSecondary }]} numberOfLines={1}>
        {cleanLabel}
      </Text>
      <TouchableOpacity onPress={onPressDate} activeOpacity={0.7} style={inline.valueCell}>
        <Text style={[inline.rowText, { color: hasDate ? colors.text : colors.textTertiary }]} numberOfLines={1}>
          {hasDate ? dateText : datePlaceholder || '—'}
        </Text>
      </TouchableOpacity>
      <TouchableOpacity onPress={onPressTime} activeOpacity={0.7} style={inline.timeCell}>
        <Ionicons name="time-outline" size={15} color={colors.textSecondary} />
        <Text style={[inline.timeText, { color: timeText ? colors.text : colors.textTertiary }]}>
          {timeText || timePlaceholder}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

const inline = StyleSheet.create({
  row: {
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowInner: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  flex: { flex: 1 },
  input: {
    fontSize: 17,
    padding: 0,
  },
  multiline: {
    fontSize: 16,
    minHeight: 96,
    padding: 0,
  },
  rowText: {
    fontSize: 16,
  },
  rowLabel: {
    flex: 1,
    fontSize: 16,
  },
  valueCell: {
    paddingLeft: 12,
  },
  timeCell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingLeft: 14,
    minWidth: 92,
    justifyContent: 'flex-end',
  },
  timeText: {
    fontSize: 16,
    fontVariant: ['tabular-nums'],
  },
  // A short note (a ticket type's description): one line that grows.
  multilineCompact: {
    fontSize: 16,
    minHeight: 22,
    maxHeight: 120,
    padding: 0,
  },
});

/**
 * YYYY-MM-DD from the device's LOCAL calendar date. toISOString() is UTC, so an
 * evening event west of UTC (20:00 in Haiti is 00:00Z next day) read back a day
 * late, and a date picked east of UTC (local midnight is the previous day in
 * UTC) saved a day early. The draft's times are local, so its dates must be too.
 */
/** "7:00 PM": the time format the draft stores. */
function to12h(d: Date): string {
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

function toLocalDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function CreateEventFlowRefactored() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const navigation = useNavigation();
  const route = useRoute<RouteProp<RouteParams, 'EditEvent'>>();
  const insets = useSafeAreaInsets();
  const { user, userProfile, refreshUserProfile } = useAuth();
  const { mode, setMode } = useAppMode();
  // New events belong to the org being acted for (own, or a team the person
  // runs as admin/manager); created_by stays the person (lib/api/events.ts).
  const activeOrg = useActiveOrg();
  const eventOrgId =
    activeOrg.orgId && activeOrg.can('manage_events') ? activeOrg.orgId : userProfile?.id || null;
  // Payout setup is the org owner's alone.
  const canManagePayouts = activeOrg.can('owner_only');
  const { t, language } = useI18n();
  const showAlert = useAppAlert();
  const [saving, setSaving] = useState(false);
  // One save at a time: a second tap while the first was still uploading ran a
  // second save, and its "Success" Back left the event page for the dashboard.
  const submitFlight = useRef(createSingleFlight()).current;
  // Set once the event is saved: the draft autosave stops, so a write queued
  // just before can't bring back the pre-save form as a "continue?" draft.
  const savedRef = useRef(false);
  // A downloaded update must not restart the app under unsaved work (iOS
  // applies updates when the app goes to the background; Android waits for
  // the next cold start: lib/otaUpdates).
  useHoldUpdateReload();
  const [isKeyboardVisible, setIsKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  // Measured height of the pinned footer, so the canvas's bottom padding clears it
  // by a real amount rather than a guessed constant. Seeded with the static height
  // (16 top pad + 56 button + 32 iOS bottom pad) for the first frame.
  const [footerHeight, setFooterHeight] = useState(104);
  // Slow Ken Burns drift on the entry background: ~14s per direction, gentle
  // scale+pan. Premium motion without a native video module (expo-video needs
  // a real build; this ships OTA). Native driver, transform-only.
  const entryDrift = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(entryDrift, { toValue: 1, duration: 14000, useNativeDriver: true }),
        Animated.timing(entryDrift, { toValue: 0, duration: 14000, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [entryDrift]);
  const [loadingEvent, setLoadingEvent] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  // How many fields failed validation on the last Save attempt. Drives the
  // "Fix N field(s)" banner so off-screen errors don't make Create look broken.
  const [errorCount, setErrorCount] = useState(0);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const confirmSwipe = useSwipeToClose(() => setConfirmVisible(false), confirmVisible);
  // Ref to the single scrolling canvas so a failed Save can scroll the user back
  // to the top where the error banner + first required fields live.
  const scrollRef = useRef<ScrollView>(null);
  // Haiti commune search dropdown visibility.
  const [communeListOpen, setCommuneListOpen] = useState(false);
  // Advanced-settings disclosure (POSH Show/Hide advanced settings).
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // Venue details start folded: one quiet row with a count (premium = quiet).
  const [venueDetailsOpen, setVenueDetailsOpen] = useState(false);
  // Natural aspect ratio of the uploaded poster (width / height), measured on
  // load so the preview renders at the flyer's TRUE proportions (posh shows
  // the poster as-is rather than forcing 2:3). Clamped to a sane band so a
  // degenerate panorama can't collapse the hero. null until first load; the
  // empty state keeps the 4:5 frame.
  const [posterAspect, setPosterAspect] = useState<number | null>(null);

  // Date/time picker visibility (ported from Step3ScheduleRefactored).
  const [showStartDate, setShowStartDate] = useState(false);
  const [showStartTime, setShowStartTime] = useState(false);
  const [showEndDate, setShowEndDate] = useState(false);
  const [showEndTime, setShowEndTime] = useState(false);
  const [scheduleErrorKey, setScheduleErrorKey] = useState<string | null>(null);
  // The start the edited event was saved with (epoch ms): an event that already
  // happened can still be edited (its poster, its words) as long as its start
  // stays put; only a NEW or MOVED start may not be in the past.
  const savedStartRef = useRef<number | null>(null);

  // Per-tier sale-window AND validity-window pickers. One shared DateTimePicker
  // modal is driven by this object (which tier, which bound, date vs time) so any
  // number of tiers reuse the same picker infra as the schedule rows. `field`
  // covers both windows: start/end = SALE (purchase) window; validStart/validEnd
  // = VALIDITY (entry-admission) window.
  type SalePickerField = 'start' | 'end' | 'validStart' | 'validEnd';
  const [salePicker, setSalePicker] = useState<
    { tierIndex: number; field: SalePickerField; mode: 'date' | 'time' } | null
  >(null);
  // Which tiers have the "Set a sale period" switch revealed. Falls back to
  // "open" when a loaded tier already carries a bound (edit mode).
  const [salePeriodOpen, setSalePeriodOpen] = useState<Record<number, boolean>>({});
  // Which tiers have the "Set a validity period" switch revealed (parallel to
  // salePeriodOpen). Falls back to "open" when a loaded tier carries a bound.
  const [validityPeriodOpen, setValidityPeriodOpen] = useState<Record<number, boolean>>({});

  // Recurring "until date" picker visibility, and which repeat mode is active.
  // 'count' = the 2–52 stepper (recurrence_count); 'until' = a date picker
  // (recurrence_end_date). Only one mode drives generation at a time.
  const [showRecurrenceEndDate, setShowRecurrenceEndDate] = useState(false);
  const [recurrenceMode, setRecurrenceMode] = useState<'count' | 'until'>('count');

  // Edit mode: whether to apply this edit to every event in the loaded series.
  // series_id is captured from the loaded event (create/no-series → null).
  const [seriesId, setSeriesId] = useState<string | null>(null);
  // Edit mode: the zone, country and city the event was stored with, so a save
  // keeps a stored zone only while the event is still at that place
  // (resolveEventTimezone). Null on create: the zone follows the place.
  const storedPlaceRef = useRef<{ timezone: unknown; country: unknown; city: unknown } | null>(null);
  // What the event has sold (edit mode): the floor for its event-wide capacity.
  const ticketsSoldRef = useRef(0);
  // The policy the event already had (edit mode), and whether the organizer
  // touched the picker. An event without a policy only gets one when they do.
  const storedRefundPolicyRef = useRef<ReturnType<typeof refundPolicySnapshot>>(null);
  const refundTouchedRef = useRef(false);
  // Edit mode: whether the stored event was already password-protected (so a
  // code hash exists and a blank code field may keep it).
  const storedProtectedRef = useRef(false);
  const [applyToSeries, setApplyToSeries] = useState(false);

  const eventId = route.params?.eventId;
  const isEditMode = !!eventId;

  // In create mode the two-choice entry chooser is shown first; edit mode
  // jumps straight into the canvas (mode derived from the loaded event).
  const [entryChosen, setEntryChosen] = useState(isEditMode);

  // Single source of truth for all form data
  const [eventDraft, setEventDraft] = useState<EventDraft>({
    title: '',
    description: '',
    category: 'Music',
    banner_image_url: '',
    venue_name: '',
    country: 'HT',
    department: 'Ouest',
    city: 'Port-au-Prince',
    commune: '',
    address: '',
    start_date: '',
    start_time: '',
    end_date: '',
    end_time: '',
    timezone: 'America/Port-au-Prince',
    ticket_tiers: [{ name: 'General Admission', price: '0', quantity: '100', description: '', unlimited: false }],
    currency: 'HTG',
    is_rsvp: false,
    pay_at_door: false,
    capacity: '100',
    show_on_explore: true,
    video_url: '',
    poster_alt: '',
    spotify_url: '',
    guestlist_visibility: 'faces',
    show_going_count: false,
    national_day: '',
    occasion: '',
    languages: [],
    theme_key: '',
    recurrence: 'none',
    recurrence_count: 4,
    recurrence_end_date: '',
    is_password_protected: false,
    access_code: '',
    requires_approval: false,
    plus_ones_max: 0,
    selection_mode: 'host',
    draw_confirm_hours: DRAW_CONFIRM_HOURS_DEFAULT,
    draw_show_count: true,
    family_registration: false,
    family_max: 6,
    is_online: false,
    fee_incidence: '',
    refund_draft: draftFromPolicy(DEFAULT_REFUND_POLICY),
    capacity_total: '',
    lineup: [],
    amenities: [],
    venue_setting: null,
    age_policy: null,
    dress_code: null,
    add_ons: [],
    registration_questions: [],
    ticket_names: 'per_ticket',
  });

  // Track keyboard visibility AND height. The height drives the canvas's
  // bottom padding directly — we deliberately do NOT use RN's
  // automaticallyAdjustKeyboardInsets: it applies a native contentInset that
  // iOS sometimes fails to remove after interactive drag-dismiss, leaving the
  // canvas scrollable a full keyboard-height past its end. Toggling the prop
  // off does not clear an inset already applied, which is why the first fix
  // ("gate it on visibility") did not hold. JS-owned padding cannot get stuck:
  // it is recomputed from state on every render.
  useEffect(() => {
    const keyboardWillShow = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e) => {
        setIsKeyboardVisible(true);
        setKeyboardHeight(e?.endCoordinates?.height ?? 300);
      }
    );
    const keyboardWillHide = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        setIsKeyboardVisible(false);
        setKeyboardHeight(0);
      }
    );

    return () => {
      keyboardWillShow.remove();
      keyboardWillHide.remove();
    };
  }, []);

  const loadEventData = async () => {
    setLoadingEvent(true);
    try {
      const event = await getEventById(eventId!);
      if (event) {
        // Convert event data to draft format
        const startDate = new Date(event.start_datetime);
        // Events with no end date leave the end blank: an Invalid Date here
        // used to throw on toISOString() and crash edit mode.
        const endDate = event.end_datetime ? new Date(event.end_datetime) : null;
        const hasStart = !isNaN(startDate.getTime());
        savedStartRef.current = hasStart ? startDate.getTime() : null;
        const loadedZone = isValidZone((event as any).timezone)
          ? (event as any).timezone
          : zoneForPlace((event as any).country || 'HT', (event as any).is_online ? '' : (event as any).city);
        const wallClock = (d: Date) => {
          const p = toZonedParts(d, loadedZone);
          return p ? { date: p.date, time: hhmmTo12(p.time) } : { date: toLocalDateString(d), time: formatTime(d) };
        };
        const hasEnd = !!endDate && !isNaN(endDate.getTime());

        const formatTime = (date: Date) => {
          const hours = date.getHours();
          const minutes = date.getMinutes().toString().padStart(2, '0');
          const ampm = hours >= 12 ? 'PM' : 'AM';
          const displayHours = hours % 12 || 12;
          return `${displayHours}:${minutes} ${ampm}`;
        };

        // The tiers come from the `ticket_tiers` COLLECTION — the canonical
        // copy, with doc ids and sold counts. The array embedded on the event
        // doc is display data and is missing entirely on web-created events, so
        // reading only that showed one default tier, and saving it then wiped
        // the real ones. The embedded array is the fallback when the
        // collection has nothing; when both exist, a collection doc is merged
        // over its embedded twin (by id, else name) so no per-tier field is lost.
        const embeddedTiers: any[] = Array.isArray(event.ticket_tiers) ? event.ticket_tiers : [];
        let sourceTiers: any[] = embeddedTiers;
        try {
          const tierSnap = await getDocs(
            query(collection(db, 'ticket_tiers'), where('event_id', '==', eventId))
          );
          const docs = tierSnap.docs
            .map((d) => ({ ...(d.data() as any), id: d.id }))
            // A tier removed in an earlier edit stays (deactivated) for its
            // sales history; it never comes back into the editor.
            .filter(isLiveTier)
            .sort((a: any, b: any) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
          if (docs.length > 0) {
            sourceTiers = docs.map((d: any) => {
              const twin =
                embeddedTiers.find((e) => e?.id && e.id === d.id) ||
                embeddedTiers.find(
                  (e) => !e?.id && String(e?.name ?? '').trim() === String(d.name ?? '').trim()
                );
              return { ...(twin || {}), ...d };
            });
          }
        } catch (tierError) {
          console.error('Error loading ticket tiers; using the embedded copy:', tierError);
        }

        // Convert ticket_tiers from database format (numbers) to form format (strings)
        const formattedTicketTiers = sourceTiers.length > 0
          ? sourceTiers.map((tier: any) => {
              const rawQty = tier.total_quantity ?? tier.quantity ?? tier.available ?? 100;
              const unlimited = Boolean(tier.unlimited) || Number(rawQty) >= Number(UNLIMITED_SENTINEL);
              return {
                // Only a real collection doc id — an embedded entry's id is
                // trusted only once it has matched a doc above.
                ...(sourceTiers !== embeddedTiers && tier.id ? { id: String(tier.id) } : {}),
                sold_quantity: soldQuantityOf(tier),
                name: tier.name || 'General Admission',
                // A door tier shows its door price (lib/composerFields tierEditorPrice).
                price: tierEditorPrice(tier),
                // Unlimited tiers store a large sentinel; don't surface it as the field value.
                quantity: unlimited ? '' : String(rawQty),
                // A description equal to the name is the old save placeholder.
                description: tierDescriptionFrom(tier),
                unlimited,
                // Restore any stored sale window (ISO strings) so editing keeps it.
                sale_start: tier.sales_start || undefined,
                sale_end: tier.sales_end || undefined,
                // Restore any stored entry-validity window (ISO strings).
                valid_from: tier.valid_from || undefined,
                valid_until: tier.valid_until || undefined,
                // Per-tier options — same fallbacks the web composer hydrates with.
                max_per_order:
                  Number(tier.max_per_order ?? tier.maxPerOrder ?? 0) > 0
                    ? String(tier.max_per_order ?? tier.maxPerOrder)
                    : '',
                hidden: (tier.hidden ?? tier.is_active === false) === true,
                waitlist: Boolean(tier.waitlist ?? tier.enable_waitlist ?? (event as any).enable_waitlist),
              };
            })
          : [{ name: 'General Admission', price: '0', quantity: '100', description: '', unlimited: false }];

        // `is_rsvp` (mobile) or `ticket_name: 'RSVP'` (web).
        const isRsvp = isRsvpEvent(event as any);
        const isDoor = composerModeOf(event as any, sourceTiers) === 'door';
        // The free tier an RSVP saves back into (same pick as rsvpSourceTier).
        const rsvpTier = isRsvp
          ? sourceTiers.find((tier: any) => Number(tier?.price ?? 0) === 0) || null
          : null;

        // Department: prefer the stored value; otherwise derive from the stored
        // city (arrondissement main-city) via the Haiti geo dataset.
        const storedCity = event.city || '';
        const resolvedDepartment =
          (event as any).department || departmentForCity(storedCity) || '';

        const start0 = hasStart ? wallClock(startDate) : { date: '', time: '' };
        const end0 = hasEnd ? wallClock(endDate!) : { date: '', time: '' };
        setEventDraft({
          title: event.title || '',
          description: event.description || '',
          category: event.category || '',
          // The poster is stored in banner_image_url (cover_image_url is a
          // legacy fallback) — reading only cover left edit mode showing the
          // empty "Upload Flyer" state for events that DO have a poster.
          banner_image_url: (event as any).banner_image_url || event.cover_image_url || '',
          banner_original_url: (event as any).banner_original_url || null,
          banner_crop: (event as any).banner_crop || null,
          banner_original_for: (event as any).banner_image_url || event.cover_image_url || null,
          poster_template: (event as any).poster_template || null,
          venue_name: event.venue_name || '',
          country: (event as any).country || 'HT',
          department: resolvedDepartment,
          city: storedCity,
          commune: event.commune || '',
          address: event.address || '',
          // The stored times read back as the venue's wall clock, in the
          // event's own zone, whatever zone the phone is in (lib/zonedTime).
          start_date: hasStart ? start0.date : '',
          start_time: hasStart ? start0.time : '',
          end_date: hasEnd ? end0.date : '',
          end_time: hasEnd ? end0.time : '',
          // The stored zone; buildEventData keeps it only while the place is unchanged.
          timezone: typeof (event as any).timezone === 'string' ? (event as any).timezone : '',
          ticket_tiers: formattedTicketTiers,
          // A missing currency follows the event's country (HTG for Haiti), as on the web.
          currency: event.currency || defaultCurrencyForCountry((event as any).country || 'HT'),
          is_rsvp: isRsvp && !isDoor,
          pay_at_door: isDoor,
          capacity: isRsvp
            ? rsvpCapacityFrom(event as any, rsvpTier, UNLIMITED_SENTINEL)
            : String((event as any).total_tickets ?? formattedTicketTiers[0]?.quantity ?? '100'),
          // Advanced settings — default to visible/on when the field is absent.
          show_on_explore: (event as any).show_on_explore !== false,
          video_url: (event as any).video_url || '',
          poster_alt: typeof (event as any).poster_alt === 'string' ? (event as any).poster_alt : '',
          spotify_url: (event as any).spotify_url || '',
          // New field first, then the legacy boolean for older events.
          guestlist_visibility: guestlistVisibilityFrom(event as any),
          show_going_count: (event as any).show_going_count === true,
          national_day: typeof (event as any).national_day === 'string' ? (event as any).national_day : '',
          occasion: parseOccasion((event as any).occasion) || '',
          languages: cleanEventLanguages((event as any).languages),
          // Poster-theme override; default '' (Auto) when the field is absent.
          theme_key: (event as any).theme_key || '',
          // Recurrence is create-only; editing never regenerates a series. The
          // control is hidden in edit mode, so force 'none' here. (A stored
          // series_id on the doc is left untouched — we read but don't act on it.)
          recurrence: 'none',
          recurrence_count: 4,
          recurrence_end_date: '',
          // Reflect the gate flag; the hash is write-only, so the code input
          // stays blank (a blank code on save preserves the existing hash).
          is_password_protected: Boolean((event as any).is_password_protected),
          access_code: '',
          requires_approval: (event as any).requires_approval === true,
          plus_ones_max: plusOnesSetting(event as any),
          selection_mode: (event as any).selection_mode === 'draw' ? 'draw' : 'host',
          draw_confirm_hours: drawConfirmHours(event as any),
          draw_show_count: (event as any).draw_show_count !== false,
          family_registration: (event as any).family_registration === true,
          family_max: familyMax({ family_registration: true, family_max: (event as any).family_max }),
          is_online: Boolean((event as any).is_online),
          // Only an explicit choice counts; anything else follows the country.
          fee_incidence:
            (event as any).fee_incidence === 'buyer' || (event as any).fee_incidence === 'organizer'
              ? (event as any).fee_incidence
              : '',
          lineup: lineupFromEvent((event as any).guestlist),
          ...venueDetailsOf(event),
          add_ons: eventAddOns(event as any),
          refund_draft: draftFromPolicy(normalizeRefundPolicy((event as any).refund_policy)),
          capacity_total: capacityTotalOf(event as any) ? String(capacityTotalOf(event as any)) : '',
          registration_questions: normalizeQuestions((event as any).registration_questions),
          ticket_names: (event as any).ticket_names === 'per_order' ? 'per_order' : 'per_ticket',
        });
        ticketsSoldRef.current = Math.max(0, Number((event as any).tickets_sold) || 0);
        storedRefundPolicyRef.current = refundPolicySnapshot((event as any).refund_policy);
        // Capture the series membership so edit mode can offer "apply to series".
        setSeriesId((event as any).series_id || null);
        storedProtectedRef.current = Boolean((event as any).is_password_protected);
        storedPlaceRef.current = {
          timezone: (event as any).timezone,
          country: (event as any).country || 'HT',
          city: storedCity,
        };
      }
    } catch (error) {
      console.error('Error loading event:', error);
      showAlert(t('common.error'), t('organizerCreateEventFlow.loadError'));
      navigation.goBack();
    } finally {
      setLoadingEvent(false);
    }
  };

  // Load event data if in edit mode
  useEffect(() => {
    if (isEditMode && eventId) {
      loadEventData();
    }
  }, [isEditMode, eventId]);

  // Generic update function - any field can be updated
  const updateDraft = (updates: Partial<EventDraft>) => {
    setEventDraft(prev => ({ ...prev, ...updates }));
  };

  // ── Draft autosave (port of Tikra 11b9efe1 + 0e27270f). The form saves
  // itself on the phone as you go, one slot per signed-in account for a new
  // event and one per edited event; reopening offers to continue. Cleared once
  // the event is saved, and on sign-out (AuthContext USER_SCOPED_PREFIXES).
  // The access code is never written to the phone.
  const draftOwner = user?.uid || '';
  const DRAFT_KEY = `${EVENT_DRAFT_PREFIX}${draftOwner || 'anon'}_${isEditMode ? eventId : 'new'}`;
  const [draftReady, setDraftReady] = useState(false);
  const draftBaseline = useRef<string>('');
  useEffect(() => {
    // Once only; edit mode waits until the event has loaded (it has a title),
    // so the load can't overwrite a draft someone chose to continue.
    if (draftReady || !draftOwner) return;
    if (isEditMode && (loadingEvent || !eventDraft.title)) return;
    let live = true;
    (async () => {
      draftBaseline.current = JSON.stringify(eventDraft);
      const raw = await AsyncStorage.getItem(DRAFT_KEY).catch(() => null);
      let saved: any = null;
      try {
        saved = raw ? JSON.parse(raw) : null;
      } catch {
        saved = null;
      }
      const draft = saved?.owner === draftOwner ? saved?.draft : null;
      if (live && draft && JSON.stringify(draft) !== JSON.stringify(stripDraftSecrets(eventDraft)) && (draft.title || draft.description)) {
        showAlert(
          t('organizerCreateEventFlow.draftResume.title'),
          t('organizerCreateEventFlow.draftResume.body'),
          [
            {
              text: t('organizerCreateEventFlow.draftResume.discard'),
              style: 'destructive',
              onPress: () => {
                AsyncStorage.removeItem(DRAFT_KEY).catch(() => {});
              },
            },
            {
              text: t('organizerCreateEventFlow.draftResume.continue'),
              onPress: () => {
                setEventDraft((prev) => ({ ...prev, ...draft }));
                setEntryChosen(true);
              },
            },
          ] as any
        );
      }
      if (live) setDraftReady(true);
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingEvent, !!eventDraft.title, draftOwner]);
  useEffect(() => {
    if (!draftReady || !draftOwner || savedRef.current) return;
    const json = JSON.stringify(eventDraft);
    if (json === draftBaseline.current) return;
    const id = setTimeout(() => {
      if (savedRef.current) return;
      AsyncStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ owner: draftOwner, draft: stripDraftSecrets(eventDraft), updatedAt: Date.now() })
      ).catch(() => {});
    }, 600);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventDraft, draftReady, draftOwner]);
  const clearSavedDraft = () => {
    AsyncStorage.removeItem(DRAFT_KEY).catch(() => {});
  };

  // Coming-soon markets (e.g. Dominican Republic) allow FREE/RSVP events only:
  // there's no payout rail yet. Force the free path whenever such a country is
  // selected (covers edit mode / any entry path), so validation + save use RSVP.
  useEffect(() => {
    // Paid tickets wait for the country; pay at the door works everywhere.
    if (isComingSoon((eventDraft as any).country) && !eventDraft.is_rsvp && !eventDraft.pay_at_door) {
      updateDraft({ is_rsvp: true });
    }
  }, [eventDraft.country, eventDraft.is_rsvp, eventDraft.pay_at_door]);

  // From an occasion page (OccasionScreen): tagged for it, or filled in from
  // one of its ideas (title, a line, category, a date inside it), or from one
  // of its holiday posters (holiday=<id>). An idea that names a poster, and a
  // poster on its own, open with that poster applied, photo and all. Once.
  const occasionParam = (route.params as any)?.occasion as string | undefined;
  const ideaParam = (route.params as any)?.idea as string | undefined;
  const holidayParam = (route.params as any)?.holiday as string | undefined;
  useEffect(() => {
    if (isEditMode) return;
    const idea = ideaById(ideaParam);
    if (idea) {
      const copy = ideaText(idea, language);
      updateDraft({
        title: copy.title,
        description: copy.description,
        category: CATEGORIES.includes(idea.appCategory) ? idea.appCategory : 'Other',
        occasion: idea.occasion,
        start_date: ideaDate(idea),
        start_time: idea.time,
      });
    } else if (parseOccasion(occasionParam)) {
      updateDraft({ occasion: parseOccasion(occasionParam)! });
    }
    const posterId = holidayParam || idea?.poster;
    if (!posterId) return;
    let alive = true;
    loadHolidayTemplates()
      .then(async (all) => {
        const h = all.find((x) => x.id === posterId);
        if (!h || !alive) return;
        const spec = holidaySpec(h);
        // The poster's own facts when it opened Create Event without an idea.
        const own = idea
          ? null
          : {
              title: h.title[(['en', 'fr', 'ht'].includes(language) ? language : 'en') as 'en' | 'fr' | 'ht'],
              occasion: h.occasion,
              category: CATEGORIES.includes(h.appCategory) ? h.appCategory : 'Other',
              start_date: ideaDate({ occasion: h.occasion, day: 0 } as any),
              start_time: h.time,
            };
        if (own) updateDraft(own);
        const facts: PosterFacts = {
          title: own?.title || (idea ? ideaText(idea, language).title : t('posterTemplates.sampleTitle')),
          date: own?.start_date || (idea ? ideaDate(idea) : new Date().toISOString().slice(0, 10)),
          time: own?.start_time || idea?.time || '20:00',
        };
        // The live preview straight away, then the stored poster.
        updateDraft({ poster_template: spec, banner_image_url: `${API_BASE_URL}/api/posters/preview?${posterQuery(facts, spec, language)}` });
        try {
          const url = await makePoster(facts, spec, language);
          if (alive) updateDraft({ banner_image_url: url });
        } catch {
          /* the preview stays; the save draws it */
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [occasionParam, ideaParam, holidayParam]);
  const [occasionsOpen, setOccasionsOpen] = useState(false);

  // Choose the entry mode (sell tickets vs free RSVP) and enter the canvas.
  const chooseMode = (mode: ComposerMode) => {
    updateDraft({ is_rsvp: mode === 'rsvp', pay_at_door: mode === 'door' });
    setEntryChosen(true);
  };

  const getCategoryLabel = (categoryId: string) => {
    const key = CATEGORY_LABEL_KEYS[categoryId] || CATEGORY_LABEL_KEYS.Other;
    return t(key);
  };

  // Flyer pick. The empty frame's primary button opens the OS picker directly;
  // its quiet link (and tapping an uploaded poster) opens the curated library
  // sheet, whose Upload pill falls through to the same picker.
  const [showFlyerLibrary, setShowFlyerLibrary] = useState(false);
  const [showPosterTemplates, setShowPosterTemplates] = useState(false);

  const cropImage = useImageCrop();
  // Frame a picked flyer 4:5 (pinch to zoom, drag to move). Cancel keeps the old flyer.
  // The photo it was cropped from is kept too (downscaled), so Adjust can
  // re-frame the flyer later without a new upload.
  async function applyPickedFlyer(asset: ImagePicker.ImagePickerAsset) {
    const framed = await cropImage(asset as any, POSTER_ASPECT, { keepOriginal: true });
    if (!framed) return;
    if (!framed.cropped) showAlert(t('imageCrop.titlePoster'), t('imageCrop.failed'));
    updateDraft({
      banner_image_url: framed.uri,
      poster_template: null,
      banner_original_url: framed.cropped ? framed.originalUri ?? null : null,
      banner_crop: framed.cropped ? framed.crop ?? null : null,
      banner_original_for: framed.uri,
    });
  }

  // ── Adjust: re-frame the CURRENT flyer (no new upload) ──
  // From the kept original at its last framing, else from the flyer itself
  // (older and imported events). Not for a template poster (redrawn on save).
  const flyerOriginal = pairedOriginal(
    eventDraft.banner_image_url,
    { for: eventDraft.banner_original_for, url: eventDraft.banner_original_url, crop: eventDraft.banner_crop },
    !!eventDraft.poster_template,
  );
  const flyerAdjustSource = posterAdjustSource({
    banner: eventDraft.banner_image_url,
    original: flyerOriginal.banner_original_url,
    crop: flyerOriginal.banner_crop,
    hasTemplate: !!eventDraft.poster_template,
  });
  const [adjustingFlyer, setAdjustingFlyer] = useState(false);
  // Flyers that couldn't be downloaded here (an imported poster's host refused):
  // only Replace is offered for them.
  const [unadjustable, setUnadjustable] = useState<string[]>([]);
  const canAdjustFlyer = !!flyerAdjustSource && !unadjustable.includes(flyerAdjustSource.url);

  async function adjustFlyer() {
    const src = flyerAdjustSource;
    if (!src || adjustingFlyer) return;
    setAdjustingFlyer(true);
    // The screen already holds OTA reloads while it is open (useHoldUpdateReload).
    try {
      // The cropper and its WebView read a local file: a remote flyer is
      // downloaded to the cache first (on the device, never through our server).
      let local = src.url;
      let mimeType = 'image/jpeg';
      if (/^https?:\/\//i.test(src.url)) {
        const tmp = `${FileSystem.cacheDirectory}adjust-${Date.now()}`;
        const res = await FileSystem.downloadAsync(src.url, tmp);
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
        const type = String(res.headers?.['Content-Type'] || res.headers?.['content-type'] || '').split(';')[0].trim();
        if (/^image\/[\w.+-]+$/.test(type)) mimeType = type;
        const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : mimeType === 'image/gif' ? 'gif' : 'jpg';
        local = `${tmp}.${ext}`;
        await FileSystem.moveAsync({ from: res.uri, to: local });
      }
      const size = await new Promise<{ width: number; height: number }>((resolve, reject) =>
        RNImage.getSize(local, (width, height) => resolve({ width, height }), reject),
      );
      const reuse = reusableOriginal(src);
      const framed = await cropImage({ uri: local, ...size, mimeType }, POSTER_ASPECT, {
        initialCrop: src.crop,
        // An imported flyer keeps a copy of what it was cropped from.
        keepOriginal: !reuse,
      });
      if (!framed) return;
      if (!framed.cropped) {
        // The flyer stays as it was.
        showAlert(t('imageCrop.titlePoster'), t('organizerCreateEventFlow.canvas.adjustUnavailable'));
        return;
      }
      updateDraft({
        banner_image_url: framed.uri,
        poster_template: null,
        banner_original_url: reuse ?? framed.originalUri ?? null,
        banner_crop: framed.crop ?? null,
        banner_original_for: framed.uri,
      });
    } catch (e) {
      console.warn('Adjust flyer failed:', (e as any)?.message || e);
      setUnadjustable((u) => (u.includes(src.url) ? u : [...u, src.url]));
      showAlert(t('imageCrop.titlePoster'), t('organizerCreateEventFlow.canvas.adjustUnavailable'));
    } finally {
      setAdjustingFlyer(false);
    }
  }
  const pickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        // Not the OS editor: iOS's only ever crops to a square (the `aspect`
        // prop is Android-only), which chopped posters. Our own 4:5 framing
        // step follows instead (pinch, drag, zoom; components/ImageCropModal).
        allowsEditing: false,
        quality: 0.8,
      });

      if (!result.canceled && result.assets?.[0]) {
        // Cancel keeps the flyer that was there. Library and template posters
        // never come through here, so they are not cropped.
        await applyPickedFlyer(result.assets[0]);
      }
    } catch (e) {
      console.error('Error picking flyer:', e);
      showAlert(t('common.error'), t('verification.common.failedToPickImageFromLibrary'));
    }
  };

  // ── Fill from flyer ──
  // The website reads the flyer (POST /api/flyers/read: Tesseract + rules for
  // English, French and Kreyòl, no AI), so this needs no native module. A
  // flyer still on the phone is uploaded first; the draft keeps the uploaded
  // URL so saving does not upload it twice. Only empty fields are filled.
  const [flyerReading, setFlyerReading] = useState(false);
  const readFlyer = async () => {
    if (flyerReading || !eventDraft.banner_image_url) return;
    setFlyerReading(true);
    try {
      let url = eventDraft.banner_image_url;
      if (isDeviceOnlyImageUri(url)) {
        const local = url;
        url = await uploadEventFlyer(userProfile?.id || '', url);
        // The kept original (Adjust) stays paired with the uploaded flyer.
        updateDraft({
          banner_image_url: url,
          ...(eventDraft.banner_original_for === local ? { banner_original_for: url } : {}),
        });
      }
      const { read } = await backendJson<{ read: FlyerRead }>('/api/flyers/read', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      const { patch, filled, check, currencyNote } = flyerDraftPatch(
        read,
        eventDraft,
        currenciesForCountry(eventDraft.country || 'HT') as string[]
      );
      updateDraft(patch as Partial<EventDraft>);
      const fields = (list: string[]) => list.map((f) => t(`flyerRead.fields.${f}`)).join(', ');
      const lines = [
        filled.length ? t('flyerRead.filled', { fields: fields(filled) }) : t('flyerRead.nothing'),
        check.length ? t('flyerRead.check', { fields: fields(check) }) : '',
        currencyNote ? t('flyerRead.currency', { currency: currencyNote }) : '',
        read.personal_details.length ? t('flyerRead.personal', { items: read.personal_details.join(', ') }) : '',
      ].filter(Boolean);
      showAlert(t('flyerRead.button'), lines.join('\n\n'));
    } catch (e: any) {
      // /api/flyers/read answers { error: 'rate_limited' } at the daily cap.
      const limited = String(e?.message || '').includes('rate_limited');
      showAlert(t('common.error'), t(limited ? 'flyerRead.limited' : 'flyerRead.error'));
    } finally {
      setFlyerReading(false);
    }
  };
  const flyerIsTemplate = !!eventDraft.poster_template || eventDraft.banner_image_url.includes('/posters/');

  // ── Location (ported from Step2Location) ──
  // The organizer's own country leads the chip row, and seeds a new draft:
  // a Miami organizer shouldn't have to scroll past Haiti and re-pick a city
  // every time ("list them by order of where the organizer is located").
  const organizerCountry = useMemo(() => {
    const stated = (userProfile as any)?.default_country;
    if (stated) return stated;
    // Profile silent — the location banner was never answered, or the account
    // predates it. Fall back to the DEVICE REGION (expo-localization, no IP,
    // no permission prompt). This only ever reorders the chips and seeds a
    // blank draft; an explicit pick and edit mode both win over it, which is
    // the line 1cab4462 drew — a guess may suggest, never decide.
    try {
      const device = getDeviceLocationInfo();
      return device.isSupported ? device.country : null;
    } catch {
      return null;
    }
  }, [userProfile]);
  // DECLARED markets lead the chip row when the organizer has stated them —
  // that's an explicit answer to "where do you run events", which beats the
  // stated default country and the device-region guess behind it. With nothing
  // declared, `orderCountriesByMarkets` falls straight through to the old
  // organizerCountry-first ordering.
  const { markets: declaredMarkets } = useDeclaredMarkets(eventOrgId);
  const orderedCountries = useMemo(
    () => orderCountriesByMarkets(COUNTRIES, declaredMarkets, organizerCountry),
    [declaredMarkets, organizerCountry]
  );

  // Seed once, for a NEW draft only — never fight an edit or a manual pick.
  // Routed through handleCountryChange so the department/city/currency cascade
  // (and the coming-soon RSVP-only rule) stays in one place.
  const seededCountryRef = useRef(false);
  useEffect(() => {
    if (isEditMode || seededCountryRef.current) return;
    // A declared market is the strongest signal there is; fall back to the
    // stated country / device region exactly as before when there is none.
    const seed = declaredMarkets[0] || organizerCountry;
    if (!seed || seed === 'HT') return;
    if (!COUNTRIES.some((c) => c.code === seed)) return;
    seededCountryRef.current = true;
    handleCountryChange(seed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [declaredMarkets, organizerCountry, isEditMode]);

  const selectedCountry = (eventDraft as any).country || 'HT';
  const isHaiti = selectedCountry === 'HT';
  // Coming-soon markets (e.g. Dominican Republic): browsable + selectable, but no
  // payout rail yet → paid tickets are disabled, only free/RSVP is allowed.
  const countryComingSoon = isComingSoon(selectedCountry);
  // Add-ons are paid items, offered only where Tikèm takes money and not on an
  // RSVP or pay-at-the-door event (nothing is charged online there).
  const addOnsAllowed =
    !eventDraft.is_rsvp && !eventDraft.pay_at_door && !countryComingSoon && isPaidAllowed(selectedCountry);
  const sellsAddOns = addOnsAllowed && eventDraft.add_ons.length > 0;
  // Pay at the door: the typed amounts are door prices (saved as door_price,
  // price 0), so the event is never paid: no payout notice, no paid gate.
  const hasPaidTier =
    sellsAddOns ||
    (!eventDraft.is_rsvp &&
      !eventDraft.pay_at_door &&
      eventDraft.ticket_tiers.some((tier) => {
        const price = parseFloat(tier.price);
        return Number.isFinite(price) && price > 0;
      }));
  // Approval is for free events only (v1): a paid tier switches it off.
  useEffect(() => {
    if (hasPaidTier && eventDraft.requires_approval) updateDraft({ requires_approval: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPaidTier, eventDraft.requires_approval]);
  const effectivePlusOnes = allowedPlusOnes(eventDraft.plus_ones_max);

  // ── Region payout-profile nudge (2026-08-12/29 tester feedback) ──
  // An event's country decides WHICH payout profile pays out — Haiti profile
  // (MonCash/bank, our KYC) vs the Stripe profile (US·CA·FR). Surface the gap
  // the moment a paid event targets a region whose profile isn't set up,
  // instead of dead-ending at publish. Unknown summary = stay quiet: this is a
  // nudge, the publish gate is the enforcement.
  const [payoutProfiles, setPayoutProfiles] = useState<{
    haiti?: { configured?: boolean };
    stripeConnect?: { configured?: boolean };
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const data = await backendJson<{ profiles?: any }>('/api/organizer/payout-config-summary');
        if (!cancelled) setPayoutProfiles(data?.profiles || null);
      } catch {
        // Nudge only — no summary, no notice.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const eventUsesStripeRail = providerForCountry(selectedCountry) === 'stripe_connect';
  const requiredProfileConfigured = payoutProfiles
    ? Boolean(
        eventUsesStripeRail
          ? payoutProfiles.stripeConnect?.configured
          : payoutProfiles.haiti?.configured
      )
    : true;
  const showStripePayoutNotice =
    hasPaidTier && !countryComingSoon && !requiredProfileConfigured;

  // ── Cross-border payout advisory (WARN, never block) ──
  // A Stripe Express account's country is fixed at creation and an organizer
  // holds exactly ONE connected account. So a US-registered organizer running a
  // Canadian event still gets paid — into the USD account, after an FX
  // conversion nobody warned them about. Say it here, at the moment the country
  // is chosen, as well as at publish.
  const usesStripeRail = providerForCountry(selectedCountry) === 'stripe_connect';
  const [connectedStripeCountry, setConnectedStripeCountry] = useState<string | null>(null);
  useEffect(() => {
    if (!usesStripeRail) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await backendFetch('/api/organizer/stripe/status');
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setConnectedStripeCountry(
          data?.connected ? normalizeSupportedCountry(data?.account?.country) || null : null
        );
      } catch {
        // Advisory only — a failed lookup simply means no warning is shown.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [usesStripeRail]);

  const payoutCountryMismatch =
    usesStripeRail && connectedStripeCountry && connectedStripeCountry !== selectedCountry
      ? connectedStripeCountry
      : null;
  // Non-Haiti countries keep the flat city list.
  const cities = CITIES_BY_COUNTRY[selectedCountry] || [];
  // Haiti gets a Département → City (arrondissement) → Commune cascade.
  const department = eventDraft.department || 'Ouest';
  const haitiCities = citiesForDepartment(department);

  const handleCountryChange = (countryCode: string) => {
    // Coming-soon markets (e.g. Dominican Republic) have no payout rail yet, so an
    // organizer may only create FREE/RSVP events there. Force the free path on
    // selection; the tickets section shows a "coming soon" notice instead of tiers.
    // Pay at the door works everywhere (no payout rail involved).
    const forceRsvp = isComingSoon(countryCode) && !eventDraft.pay_at_door ? { is_rsvp: true } : {};
    // Reset the event currency to the newly-selected country's default
    // (US→USD, CA→CAD, FR→EUR, HT→HTG) so a stale currency never carries over.
    const currency = defaultCurrencyForCountry(countryCode);
    if (countryCode === 'HT') {
      const dep = 'Ouest';
      const first = citiesForDepartment(dep)[0]?.name || '';
      updateDraft({ country: 'HT', department: dep, city: first, commune: '', currency, ...forceRsvp });
    } else {
      const newCities = CITIES_BY_COUNTRY[countryCode] || [];
      updateDraft({ country: countryCode, department: '', city: newCities[0] || '', commune: '', currency, ...forceRsvp });
    }
    setCommuneListOpen(false);
  };

  // On département select: reset city to the department's first arrondissement.
  const handleDepartmentChange = (dep: string) => {
    const first = citiesForDepartment(dep)[0]?.name || '';
    updateDraft({ department: dep, city: first, commune: '' });
    setCommuneListOpen(false);
  };

  // Accent/case-insensitive commune matching for the searchable dropdown.
  const normalizeText = (s: string) =>
    s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

  const communeSuggestions = (() => {
    if (!isHaiti) return [];
    const all = communesForCity(department, eventDraft.city);
    const q = normalizeText(eventDraft.commune);
    const matches = q
      ? all.filter((c) => normalizeText(c).includes(q))
      : all;
    return matches.slice(0, 8);
  })();

  const selectCommune = (commune: string) => {
    updateDraft({ commune });
    setCommuneListOpen(false);
    Keyboard.dismiss();
  };

  // ── Tickets (ported from Step4Tickets) ──
  type Tier = EventDraft['ticket_tiers'][number];
  const addTier = () => {
    updateDraft({
      ticket_tiers: [
        ...eventDraft.ticket_tiers,
        { name: '', price: '', quantity: '', description: '', unlimited: false },
      ],
    });
  };
  // A ready-made set (lib/ticketTypes): fills a fresh draft, otherwise adds
  // after what is there. New rows copy the first tier's price and quantity;
  // every name stays editable.
  const applyTierSet = (set: TierSet) => {
    const cur = eventDraft.ticket_tiers;
    const base = cur[0] || { name: '', price: '', quantity: '', description: '', unlimited: false };
    const fresh = set.names.map((n) => ({
      name: tierNameFor(n, language),
      price: base.price,
      quantity: base.quantity,
      description: '',
      unlimited: !!base.unlimited,
    }));
    updateDraft({ ticket_tiers: isUntouchedDraft(cur as any, 'id') ? fresh : [...cur, ...fresh] });
  };
  // A free event with several kinds of guests: the tickets canvas with every
  // tier at 0 (the event stays free; guests pick a type when they RSVP).
  const switchRsvpToTypes = () => {
    updateDraft({
      is_rsvp: false,
      pay_at_door: false,
      ticket_tiers: [{ name: '', price: '0', quantity: eventDraft.capacity || '100', description: '', unlimited: false }],
    });
  };
  const removeTier = (index: number) => {
    if (eventDraft.ticket_tiers.length > 1) {
      updateDraft({ ticket_tiers: eventDraft.ticket_tiers.filter((_, i) => i !== index) });
    }
  };
  const updateTier = (index: number, field: string, value: string) => {
    const newTiers = [...eventDraft.ticket_tiers];
    newTiers[index] = { ...newTiers[index], [field]: value };
    updateDraft({ ticket_tiers: newTiers });
  };
  // Patch multiple tier fields at once (accepts string + boolean values).
  const patchTier = (index: number, patch: Partial<Tier>) => {
    const newTiers = [...eventDraft.ticket_tiers];
    newTiers[index] = { ...newTiers[index], ...patch };
    updateDraft({ ticket_tiers: newTiers });
  };
  // Which tiers have their "Ticket options" disclosure open (closed by default,
  // so the card stays clean — POSH §2.10 progressive disclosure).
  const [tierOptionsOpen, setTierOptionsOpen] = useState<Record<number, boolean>>({});
  // Index-keyed UI state must follow a tier inserted at `at`: everything from
  // `at` on moves down one, and the copy inherits its source's state.
  const shiftForInsert = (map: Record<number, boolean>, at: number): Record<number, boolean> => {
    const next: Record<number, boolean> = {};
    Object.entries(map).forEach(([k, v]) => {
      const i = Number(k);
      next[i >= at ? i + 1 : i] = v;
    });
    if (map[at - 1] !== undefined) next[at] = map[at - 1];
    return next;
  };
  // Duplicate a tier (GA → VIP → Table): everything is copied and the copy
  // lands directly after its source, so only the rename and reprice are left.
  const duplicateTier = (index: number) => {
    const source = eventDraft.ticket_tiers[index];
    if (!source) return;
    const at = index + 1;
    updateDraft({
      ticket_tiers: [
        ...eventDraft.ticket_tiers.slice(0, at),
        // A copy is a NEW tier: no doc id, nothing sold.
        { ...source, id: undefined, key: undefined, sold_quantity: 0 },
        ...eventDraft.ticket_tiers.slice(at),
      ],
    });
    setSalePeriodOpen((prev) => shiftForInsert(prev, at));
    setValidityPeriodOpen((prev) => shiftForInsert(prev, at));
    setTierOptionsOpen((prev) => ({ ...shiftForInsert(prev, at), [at]: false }));
  };
  // Free-ticket toggle: on → price '0' & disabled; off → clear back to editable.
  const toggleFreeTier = (index: number, isFree: boolean) => {
    patchTier(index, { price: isFree ? '0' : '' });
  };
  // Unlimited-quantity toggle: on → hide qty; off → restore an editable qty.
  const toggleUnlimitedTier = (index: number, isUnlimited: boolean) => {
    patchTier(index, { unlimited: isUnlimited, quantity: isUnlimited ? '' : '100' });
  };
  const getCurrencySymbol = () => {
    switch (eventDraft.currency) {
      case 'USD':
        return '$';
      case 'CAD':
        return 'CA$';
      case 'EUR':
        return '€';
      case 'HTG':
      default:
        return 'HTG';
    }
  };

  // ── Per-tier sale window ──────────────────────────────────────────────────
  // Format an ISO datetime for the inline row: date as YYYY-MM-DD, time as
  // h:mm AM/PM (mirrors the schedule rows' local-time display).
  // The event's zone, by the same rule the save uses: ticket windows are shown
  // and picked as the VENUE's wall clock, whatever zone the phone is in
  // (lib/zonedTime carriers: a Date whose local fields are that wall clock).
  const draftZone = resolveEventTimezone({
    stored: storedPlaceRef.current?.timezone,
    storedCountry: storedPlaceRef.current?.country,
    storedCity: storedPlaceRef.current?.city,
    country: eventDraft.country || 'HT',
    city: eventDraft.is_online ? '' : eventDraft.city,
  });
  const toVenueClock = (at: Date): Date => (isValidZone(draftZone) ? toWallClockCarrier(at, draftZone) : at);
  const fromVenueClock = (carrier: Date): Date => (isValidZone(draftZone) ? fromWallClockCarrier(carrier, draftZone) : carrier);
  const formatSaleDate = (iso?: string): string => {
    if (!iso) return '';
    const raw = new Date(iso);
    if (isNaN(raw.getTime())) return '';
    const d = toVenueClock(raw);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };
  const formatSaleTime = (iso?: string): string => {
    if (!iso) return '';
    const raw = new Date(iso);
    if (isNaN(raw.getTime())) return '';
    const d = toVenueClock(raw);
    const hours = d.getHours();
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    const displayHours = hours % 12 || 12;
    return `${displayHours}:${minutes} ${ampm}`;
  };
  // A tier's sale-period section is shown when the switch was flipped on, or when
  // a loaded tier already carries a bound.
  const isSalePeriodOpen = (index: number, tier: Tier): boolean =>
    salePeriodOpen[index] ?? (!!tier.sale_start || !!tier.sale_end);
  // Toggle the section. Turning it OFF clears that tier's window.
  const toggleSalePeriod = (index: number, on: boolean) => {
    setSalePeriodOpen((prev) => ({ ...prev, [index]: on }));
    if (!on) patchTier(index, { sale_start: undefined, sale_end: undefined });
  };
  // A tier's validity-period section — parallel to sale period (see above).
  const isValidityPeriodOpen = (index: number, tier: Tier): boolean =>
    validityPeriodOpen[index] ?? (!!tier.valid_from || !!tier.valid_until);
  const toggleValidityPeriod = (index: number, on: boolean) => {
    setValidityPeriodOpen((prev) => ({ ...prev, [index]: on }));
    if (!on) patchTier(index, { valid_from: undefined, valid_until: undefined });
  };
  // Map a picker field to the tier property it edits. start/end = sale window;
  // validStart/validEnd = entry-validity window.
  const salePickerKey = (field: SalePickerField): keyof Tier =>
    field === 'start' ? 'sale_start'
      : field === 'end' ? 'sale_end'
      : field === 'validStart' ? 'valid_from'
      : 'valid_until';
  // Open the shared picker for a given tier/bound/mode.
  const openSalePicker = (index: number, field: SalePickerField, mode: 'date' | 'time') => {
    closeAllPickers();
    Keyboard.dismiss();
    setSalePicker({ tierIndex: index, field, mode });
  };
  // Seed value for the picker: the tier's current bound, or now.
  const getSalePickerValue = (): Date => {
    if (!salePicker) return new Date();
    const tier = eventDraft.ticket_tiers[salePicker.tierIndex];
    const iso = tier?.[salePickerKey(salePicker.field)] as string | undefined;
    const d = iso ? new Date(iso) : new Date();
    return toVenueClock(isNaN(d.getTime()) ? new Date() : d);
  };
  // On pick, compose the new ISO datetime (patch only the changed component) and
  // write it back to the tier.
  const handleSalePickerChange = (event: any, selected?: Date) => {
    if (Platform.OS === 'android') setSalePicker(null);
    if (!selected || !salePicker) return;
    const { tierIndex, field, mode } = salePicker;
    const key = salePickerKey(field);
    const existing = eventDraft.ticket_tiers[tierIndex]?.[key] as string | undefined;
    const stored = existing ? new Date(existing) : new Date();
    // Edited on the venue's wall clock, stored as the instant in its zone.
    const base = toVenueClock(isNaN(stored.getTime()) ? new Date() : stored);
    if (mode === 'date') {
      base.setFullYear(selected.getFullYear(), selected.getMonth(), selected.getDate());
    } else {
      base.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
    }
    patchTier(tierIndex, { [key]: fromVenueClock(base).toISOString() });
  };

  // ── Date/time helpers (ported verbatim from Step3ScheduleRefactored) ──
  const closeAllPickers = () => {
    setShowStartDate(false);
    setShowStartTime(false);
    setShowEndDate(false);
    setShowEndTime(false);
  };

  useEffect(() => {
    validateSchedule();
  }, [eventDraft.start_date, eventDraft.start_time, eventDraft.end_date, eventDraft.end_time]);

  // The moment a start date is set/changed, mirror it into the end date when the
  // end is still empty or now falls before the start — even if no time is set yet.
  // A valid, later end date the user already chose is left untouched.
  useEffect(() => {
    if (!eventDraft.start_date) return;
    if (!eventDraft.end_date || eventDraft.end_date < eventDraft.start_date) {
      updateDraft({ end_date: eventDraft.start_date });
    }
  }, [eventDraft.start_date]);

  // Every unsaved ticket row gets a local key, so an add-on can be limited to
  // it before the first save (lib/addOnDraft; swapped for its doc id on save).
  useEffect(() => {
    if (eventDraft.ticket_tiers.some((tier) => !tier.id && !tier.key)) {
      setEventDraft((prev) => ({
        ...prev,
        ticket_tiers: prev.ticket_tiers.map((tier) => (tier.id || tier.key ? tier : { ...tier, key: newDraftTierKey() })),
      }));
    }
  }, [eventDraft.ticket_tiers]);

  // When a start is set and the end is missing or not after it, the end
  // becomes start + 2 hours (lib/dateTimeDefaults). In edit mode the first
  // start we see is the saved one being loaded; keep the saved end.
  const skipEndSyncRef = useRef(isEditMode);
  useEffect(() => {
    if (eventDraft.start_date && eventDraft.start_time) {
      if (skipEndSyncRef.current) {
        skipEndSyncRef.current = false;
        return;
      }
      const s = combineDateAndTime(eventDraft.start_date, eventDraft.start_time);
      const e = eventDraft.end_date && eventDraft.end_time ? combineDateAndTime(eventDraft.end_date, eventDraft.end_time) : null;
      if (e && e.getTime() > s.getTime()) return;
      const def = defaultEndFor(s);
      updateDraft({ end_date: toLocalDateString(def), end_time: to12h(def) });
    }
  }, [eventDraft.start_date, eventDraft.start_time]);


  const validateSchedule = (): boolean => {
    if (!eventDraft.start_date || !eventDraft.start_time || !eventDraft.end_date || !eventDraft.end_time) {
      setScheduleErrorKey(null);
      return false;
    }
    const start = combineDateAndTime(eventDraft.start_date, eventDraft.start_time);
    const end = combineDateAndTime(eventDraft.end_date, eventDraft.end_time);
    // Only a new or moved start (lib/startInPast): editing a past event's
    // poster used to show this and look like it blocked the save.
    if (startMovedIntoPast(start.getTime(), Date.now(), isEditMode ? savedStartRef.current : null)) {
      setScheduleErrorKey('organizerCreateEvent.schedule.errors.startInPast');
      return false;
    }
    if (end <= start) {
      setScheduleErrorKey('organizerCreateEvent.schedule.errors.endAfterStart');
      return false;
    }
    setScheduleErrorKey(null);
    return true;
  };

  const addOneHour = (timeStr: string): string => {
    const match = timeStr.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!match) return timeStr;
    let hours = parseInt(match[1]);
    const minutes = match[2];
    let period = match[3].toUpperCase();
    hours += 1;
    if (hours > 12) {
      hours = 1;
      period = period === 'AM' ? 'PM' : 'AM';
    } else if (hours === 12) {
      period = period === 'AM' ? 'PM' : 'AM';
    }
    return `${hours}:${minutes} ${period}`;
  };

  const combineDateAndTime = (dateStr: string, timeStr: string): Date => {
    const match = timeStr.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!match) return new Date(dateStr + 'T00:00:00');
    let hours = parseInt(match[1]);
    const minutes = parseInt(match[2]);
    const period = match[3].toUpperCase();
    if (period === 'PM' && hours !== 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;
    const date = new Date(dateStr + 'T00:00:00');
    date.setHours(hours, minutes);
    return date;
  };

  // The start and end as Dates for the pickers (null until both parts are set).
  const startValue =
    eventDraft.start_date && eventDraft.start_time ? combineDateAndTime(eventDraft.start_date, eventDraft.start_time) : null;
  const endValue =
    eventDraft.end_date && eventDraft.end_time ? combineDateAndTime(eventDraft.end_date, eventDraft.end_time) : null;
  // A new start moves the end with it: start + 2h, or the same length as before.
  const changeStart = (d: Date | null) => {
    if (!d) return;
    const e = nextEndOnStartChange(startValue, d, endValue);
    updateDraft({
      start_date: toLocalDateString(d),
      start_time: to12h(d),
      end_date: toLocalDateString(e),
      end_time: to12h(e),
    });
    if (errors.start || errors.end) setErrors(({ start: _s, end: _e, ...rest }) => rest);
  };
  const changeEnd = (d: Date | null) => {
    if (!d) return;
    updateDraft({ end_date: toLocalDateString(d), end_time: to12h(d) });
    if (errors.end) setErrors(({ end: _e, ...rest }) => rest);
  };

  const getDateValue = (dateStr: string): Date => {
    return dateStr ? new Date(dateStr + 'T00:00:00') : new Date();
  };

  const getTimeValue = (timeStr: string): Date => {
    if (!timeStr) return new Date();
    const match = timeStr.match(/(\d+):(\d+)\s*(AM|PM)/i);
    if (!match) return new Date();
    let hours = parseInt(match[1]);
    const minutes = parseInt(match[2]);
    const period = match[3].toUpperCase();
    if (period === 'PM' && hours !== 12) hours += 12;
    if (period === 'AM' && hours === 12) hours = 0;
    const date = new Date();
    date.setHours(hours, minutes);
    return date;
  };

  const handleStartDateChange = (event: any, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowStartDate(false);
    if (selectedDate) updateDraft({ start_date: toLocalDateString(selectedDate) });
  };
  const handleEndDateChange = (event: any, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowEndDate(false);
    if (selectedDate) updateDraft({ end_date: toLocalDateString(selectedDate) });
  };
  // Recurring "until date" — stores an ISO date (YYYY-MM-DD) in recurrence_end_date.
  const handleRecurrenceEndDateChange = (event: any, selectedDate?: Date) => {
    if (Platform.OS === 'android') setShowRecurrenceEndDate(false);
    if (selectedDate) updateDraft({ recurrence_end_date: toLocalDateString(selectedDate) });
  };
  const handleStartTimeChange = (event: any, selectedTime?: Date) => {
    if (Platform.OS === 'android') setShowStartTime(false);
    if (selectedTime) {
      const hours = selectedTime.getHours();
      const minutes = selectedTime.getMinutes().toString().padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      const displayHours = hours % 12 || 12;
      updateDraft({ start_time: `${displayHours}:${minutes} ${ampm}` });
    }
  };
  const handleEndTimeChange = (event: any, selectedTime?: Date) => {
    if (Platform.OS === 'android') setShowEndTime(false);
    if (selectedTime) {
      const hours = selectedTime.getHours();
      const minutes = selectedTime.getMinutes().toString().padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      const displayHours = hours % 12 || 12;
      updateDraft({ end_time: `${displayHours}:${minutes} ${ampm}` });
    }
  };

  // iOS picker modal — fixed 240px height container is CRITICAL (ported from Step3).
  const renderPickerModal = (
    visible: boolean,
    title: string,
    value: Date,
    mode: 'date' | 'time',
    onChange: (event: any, date?: Date) => void,
    onClose: () => void,
    minimumDate?: Date
  ) => {
    if (Platform.OS === 'android') return null;
    return (
      <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={onClose}>
          <SafeAreaView style={styles.modalSafeArea}>
            <View style={styles.modalContent}>
              <View style={styles.modalHeader}>
                <TouchableOpacity onPress={onClose}>
                  <Text style={styles.modalButton}>{t('common.cancel')}</Text>
                </TouchableOpacity>
                <Text style={styles.modalTitle}>{title}</Text>
                <TouchableOpacity onPress={onClose}>
                  <Text style={[styles.modalButton, styles.modalButtonDone]}>{t('common.done')}</Text>
                </TouchableOpacity>
              </View>
              {/* CRITICAL: fixed-height container or the picker renders at 0 height. */}
              <View style={styles.pickerContainer}>
                <DateTimePicker
                  value={value}
                  mode={mode}
                  is24Hour={false}
                  display="spinner"
                  onChange={onChange}
                  textColor={colors.text}
                  minimumDate={minimumDate}
                  style={styles.pickerSpinner}
                />
              </View>
            </View>
          </SafeAreaView>
        </TouchableOpacity>
      </Modal>
    );
  };

  /**
   * Validate the whole draft on Save. Sets inline per-field errors (the inline
   * rows show red). No step-jumping — this is a single canvas.
   */
  /** "A paid ticket must cost at least 2.00 USD…", in the event's market currency. */
  const minPriceMessage = (): string =>
    t('organizerCreateEventFlow.validation.tierMinPrice')
      .replace('{amount}', (minPaidPriceFor(eventDraft.country) ?? 0).toFixed(2))
      .replace('{currency}', String(eventDraft.currency || '').toUpperCase());

  const validateForSubmit = (): boolean => {
    const errs: FieldErrors = {};
    if (!eventDraft.title.trim()) errs.title = t('organizerCreateEventFlow.validation.title');
    if (!eventDraft.is_online && !eventDraft.venue_name.trim()) errs.venue_name = t('organizerCreateEventFlow.validation.venue');
    if (!eventDraft.start_date || !eventDraft.start_time) errs.start = t('organizerCreateEventFlow.validation.startDate');
    if (!eventDraft.end_date || !eventDraft.end_time) errs.end = t('organizerCreateEventFlow.validation.endDate');
    else if (
      eventDraft.start_date &&
      eventDraft.start_time &&
      endNotAfterStart(
        combineDateAndTime(eventDraft.start_date, eventDraft.start_time),
        combineDateAndTime(eventDraft.end_date, eventDraft.end_time)
      )
    ) {
      errs.end = t('organizerCreateEvent.schedule.errors.endAfterStart');
    }

    if (eventDraft.is_rsvp) {
      const cap = parseInt(eventDraft.capacity || '0', 10);
      if (!Number.isFinite(cap) || cap <= 0) errs.capacity = t('organizerCreateEventFlow.validation.capacity');
      else {
        const rsvpSold = rsvpSourceTier()?.sold_quantity || 0;
        if (isQuantityBelowSold(cap, rsvpSold)) {
          errs.capacity = t('organizerCreateEventFlow.validation.tierQuantityBelowSold').replace('{sold}', String(rsvpSold));
        }
      }
    } else {
      eventDraft.ticket_tiers.forEach((tier, i) => {
        if (!tier.name.trim()) errs[`tier_${i}_name`] = t('organizerCreateEventFlow.validation.tierName');
        // Free tier (price 0) is valid; only reject empty/negative/non-numeric.
        const price = parseFloat(tier.price);
        if (tier.price === '' || !Number.isFinite(price) || price < 0) errs[`tier_${i}_price`] = t('organizerCreateEventFlow.validation.tierPrice');
        // US/CA: a paid tier costs at least 2.00; FR: at least 1.00 EUR, so an
        // absorbed fixed fee can never exceed the price (lib/minPaidPrice.ts).
        else if (!eventDraft.pay_at_door && isBelowMinPaidPrice(price, eventDraft.country)) errs[`tier_${i}_price`] = minPriceMessage();
        // Unlimited tiers have no cap, so skip the quantity requirement.
        if (!tier.unlimited) {
          const qty = parseInt(tier.quantity || '0', 10);
          if (!Number.isFinite(qty) || qty <= 0) errs[`tier_${i}_quantity`] = t('organizerCreateEventFlow.validation.tierQuantity');
          // Can't cap a tier below what it has already sold — checkout reads
          // total - sold, and the tickets already out there still exist.
          else if (isQuantityBelowSold(qty, tier.sold_quantity || 0)) {
            errs[`tier_${i}_quantity`] = t('organizerCreateEventFlow.validation.tierQuantityBelowSold').replace(
              '{sold}',
              String(tier.sold_quantity || 0)
            );
          }
        }
        // Sale window: when both bounds are set, end must be after start.
        if (tier.sale_start && tier.sale_end) {
          const s = new Date(tier.sale_start).getTime();
          const e = new Date(tier.sale_end).getTime();
          if (Number.isFinite(s) && Number.isFinite(e) && e <= s) {
            errs[`tier_${i}_sale`] = t('organizerCreateEventFlow.canvas.saleEndBeforeStart');
          }
        }
        // Validity window: when both bounds are set, valid_until must be after valid_from.
        if (tier.valid_from && tier.valid_until) {
          const vs = new Date(tier.valid_from).getTime();
          const ve = new Date(tier.valid_until).getTime();
          if (Number.isFinite(vs) && Number.isFinite(ve) && ve <= vs) {
            errs[`tier_${i}_validity`] = t('organizerCreateEventFlow.canvas.validEndBeforeStart');
          }
        }
      });
    }

    // Refund policy and event-wide capacity (same rule as the web and the rules).
    if (!eventDraft.is_rsvp) {
      const rp = policyFromDraft(eventDraft.refund_draft);
      if (!rp.ok) {
        errs.refund_policy =
          rp.error === 'percent'
            ? t('refundPolicy.editor.errorPercent')
            : rp.error === 'order'
              ? t('refundPolicy.editor.errorOrder')
              : t('refundPolicy.editor.errorHours');
      }
      const ct = validateCapacityTotal(eventDraft.capacity_total, ticketsSoldRef.current);
      if (!ct.ok) {
        errs.capacity_total =
          ct.error === 'below_sold'
            ? t('capacityTotal.belowSold', { min: ct.min ?? 0 })
            : ct.error === 'too_big'
              ? t('capacityTotal.tooBig')
              : t('capacityTotal.notWhole');
      }
    }

    // Recurrence is create-only; clamp the count into 2–52 (no hard error — a
    // bad value just gets corrected before generation).
    if (eventDraft.recurrence !== 'none') {
      const clamped = Math.max(2, Math.min(52, Math.round(eventDraft.recurrence_count || 2)));
      if (clamped !== eventDraft.recurrence_count) updateDraft({ recurrence_count: clamped });
    }

    // Password protection: a weak/blank code is a footgun (an empty code makes
    // the event permanently unpurchasable server-side, a short one is
    // brute-forceable). Require a code on create and enforce a length floor.
    if (eventDraft.is_password_protected) {
      const code = eventDraft.access_code.trim();
      // A blank code keeps the stored hash only when there IS one: turning the
      // gate on during an edit with no code left the event protected by no
      // code at all, which nobody can ever unlock (accessCodeMatches).
      if (!code && (!isEditMode || !storedProtectedRef.current)) {
        errs.access_code = t('organizerCreateEventFlow.canvas.accessCodeRequired');
      } else if (code && code.length < 6) {
        errs.access_code = t('organizerCreateEventFlow.canvas.accessCodeTooShort');
      }
    }

    setErrors(errs);
    setErrorCount(Object.keys(errs).length);
    return Object.keys(errs).length === 0;
  };

  // Save: validate, then confirm-to-publish (create) or submit directly (edit).
  const handleSave = () => {
    if (!validateForSubmit()) {
      // Off-screen errors made Create feel broken: scroll back to the top so the
      // "Fix N field(s)" banner and the first required fields are visible.
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      return;
    }
    if (isEditMode) {
      // Propagate to siblings only when the event is in a series and opted in.
      handleSubmit({ applyToSeries: !!seriesId && applyToSeries });
    } else {
      setConfirmVisible(true);
    }
  };

  // Normalize the draft into the CreateEventData shape. RSVP events collapse to
  // a single free tier sized by the attendance cap.
  // Unlimited tiers store UNLIMITED_SENTINEL (module scope, also read back by
  // loadEventData) so downstream availability logic keeps working.
  // In edit mode an RSVP event's single tier must save back into the doc it
  // came from: a loaded tier with an id that is free (an RSVP tier always is).
  const rsvpSourceTier = () =>
    eventDraft.ticket_tiers.find((tier) => tier.id && parseFloat(tier.price) === 0);
  // The national day the start date sits in or near, if any (lib/nationalDays).
  const eligibleNationalDay = nationalDayForEventDate(eventDraft.start_date || null);
  const nationalDayLabel = eligibleNationalDay ? nationalDayName(eligibleNationalDay, language) : '';

  const buildEventData = () => {
    const { lineup, fee_incidence, refund_draft, capacity_total, ...draft } = eventDraft;
    const refundPolicy = policyFromDraft(refund_draft);
    const capacityTotal = validateCapacityTotal(capacity_total, ticketsSoldRef.current);
    // Fields shared by both paths, written in the web composer's shape: the
    // resolved fee incidence (choice, else country default), the lineup as
    // `guestlist` records, and an online event's blanked location.
    const shared = {
      // The zone the event happens in (it used to be Port-au-Prince for every
      // event, so a Paris event printed six hours off on the web page).
      timezone: resolveEventTimezone({
        stored: storedPlaceRef.current?.timezone,
        storedCountry: storedPlaceRef.current?.country,
        storedCity: storedPlaceRef.current?.city,
        country: draft.country || 'HT',
        city: draft.is_online ? '' : draft.city,
      }),
      fee_incidence: incidenceForEvent({ country: draft.country, fee_incidence }),
      // Validated before save (validate); the rules check both again.
      ...(refundTouchedRef.current && refundPolicy.ok
        ? { refund_policy: refundPolicy.policy }
        : storedRefundPolicyRef.current
          ? { refund_policy: storedRefundPolicyRef.current }
          : {}),
      ...(capacityTotal.ok ? { capacity_total: capacityTotal.value } : {}),
      guestlist: lineup.filter((g) => g.name.trim()).map(lineupEntryToRecord),
      // Kept only while the date still sits near that same day.
      national_day:
        draft.national_day && eligibleNationalDay?.eventTag === draft.national_day ? draft.national_day : null,
      // Allow-listed (lib/occasions); firestore.rules refuses anything else.
      occasion: parseOccasion(draft.occasion),
      // Known codes only; firestore.rules refuses anything else.
      languages: cleanEventLanguages(draft.languages),
      ...(draft.is_online
        ? { venue_name: '', address: '', city: '', commune: '', department: '' }
        : {}),
    };
    if (draft.is_rsvp) {
      return {
        ...draft,
        ...shared,
        add_ons: [],
        currency: draft.currency || 'HTG',
        ticket_tiers: [
          {
            ...(rsvpSourceTier()?.id ? { id: rsvpSourceTier()!.id } : {}),
            name: 'RSVP',
            price: '0',
            // A cap at or above the unlimited sentinel IS unlimited: a typed
            // 10^22 used to be stored raw and printed as "0/1e+22 sold".
            ...(Number(draft.capacity) >= Number(UNLIMITED_SENTINEL)
              ? { quantity: UNLIMITED_SENTINEL, unlimited: true }
              : { quantity: draft.capacity || '0', unlimited: false }),
            description: '',
          },
        ],
      };
    }
    return {
      ...draft,
      ...shared,
      // Add-ons only where they can be sold (see addOnsAllowed).
      add_ons:
        draft.pay_at_door || isComingSoon(draft.country || 'HT') || !isPaidAllowed(draft.country || 'HT') ? [] : draft.add_ons,
      ticket_tiers: draft.ticket_tiers.map((tier) => ({
        ...tier,
        // Pay at the door: the typed amount is owed on arrival; online it costs 0.
        ...(draft.pay_at_door ? { price: '0', door_price: tier.price } : { door_price: '' }),
        quantity: tier.unlimited ? UNLIMITED_SENTINEL : tier.quantity,
      })),
    };
  };

  // The facts a poster template is drawn with. The draft keeps 12h "HH:MM AM/PM".
  const posterFacts = (): PosterFacts => {
    const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec((eventDraft.start_time || '').trim());
    let hh = m ? Number(m[1]) % 12 : 20;
    if (m && /pm/i.test(m[3] || '')) hh += 12;
    if (m && !m[3]) hh = Number(m[1]);
    return {
      title: eventDraft.title.trim() || t('posterTemplates.sampleTitle'),
      date: eventDraft.start_date || new Date().toISOString().slice(0, 10),
      time: `${String(hh).padStart(2, '0')}:${m ? m[2] : '00'}`,
      venue: eventDraft.venue_name,
      city: eventDraft.city,
      country: (eventDraft as any).country || undefined,
      lineup: eventDraft.lineup.map((g) => g.name.trim()).filter(Boolean),
    };
  };

  // The button shows its spinner from the first tap (the poster redraw and the
  // payout checks below are network round trips too), and further taps are
  // ignored until this save has finished.
  const handleSubmit = (options: SaveEventOptions) =>
    submitFlight.run(async () => {
      setSaving(true);
      try {
        await submitEvent(options);
      } finally {
        setSaving(false);
      }
    });

  // What the organizer is told when a save fails. They stay on the form.
  const saveErrorMessage = (error: any): string =>
    error?.code === 'poster-upload-failed'
        ? t('organizerCreateEventFlow.posterUploadFailed')
        : error?.code === 'deadline-exceeded'
          ? t('organizerCreateEventFlow.saveTimedOut')
          : // Firestore's own words ("Missing or insufficient permissions") mean nothing to an organizer.
            isPermissionDenied(error)
            ? t('organizerCreateEventFlow.saveDenied')
            : error?.message || (isEditMode ? t('organizerCreateEventFlow.saveFailedUpdate') : t('organizerCreateEventFlow.saveFailedCreate'));

  const submitEvent = async (options: SaveEventOptions) => {
    if (!userProfile?.id) {
      showAlert(t('common.error'), t('organizerCreateEventFlow.authRequired'));
      return;
    }

    const eventData = buildEventData();

    // A template poster is redrawn with the facts as they are NOW, so editing
    // the title or date after picking it can't leave old ones on the flyer.
    // If the redraw fails the existing poster stays.
    if (eventData.poster_template) {
      try {
        const url = await makePoster(posterFacts(), eventData.poster_template, language);
        eventData.banner_image_url = url;
        updateDraft({ banner_image_url: url });
      } catch {
        /* keep the poster already on the draft */
      }
    }
    // Never save a holiday poster's live preview: it is a picture, not a stored poster.
    if (typeof eventData.banner_image_url === 'string' && eventData.banner_image_url.includes('/api/posters/preview')) {
      eventData.banner_image_url = '';
    }

    // The kept original goes only with the flyer it was cropped into.
    {
      const kept = pairedOriginal(
        eventData.banner_image_url,
        { for: eventDraft.banner_original_for, url: eventDraft.banner_original_url, crop: eventDraft.banner_crop },
        !!eventData.poster_template,
      );
      (eventData as any).banner_original_url = kept.banner_original_url;
      (eventData as any).banner_crop = kept.banner_crop;
      delete (eventData as any).banner_original_for;
    }

    // Paid events in Stripe Connect markets need a payout account that can
    // actually accept a charge. Ask the server rather than deciding here: this
    // used to read the payout profile from Firestore and pass as long as SOME
    // stripeAccountId was present, which a client cannot improve on — it cannot
    // see charges_enabled, so an id left over from a previous platform account
    // looked healthy and the organizer published tickets nobody could buy. It
    // also only covered US/CA and silently let paid FR events through.
    const draftCountry = String((eventDraft as any).country || 'HT').toUpperCase();
    const paidTicketTiers = !eventDraft.is_rsvp && (eventData.ticket_tiers || []).some((tier) => {
      const price = parseFloat(String((tier as any).price ?? '0'));
      return Number.isFinite(price) && price > 0;
    });
    // Add-ons are paid items: an event selling them passes the same payout gates.
    const sellsAddOnsNow = ((eventData as any).add_ons || []).length > 0;
    const hasPaidTickets = paidTicketTiers || sellsAddOnsNow;
    // `publish` is undefined on the edit-mode save (handleSubmit({ applyToSeries }))
    // and on that path updateEvent() leaves is_published untouched — so an edit
    // only needs the gate when it explicitly asks to publish. createEvent()
    // instead treats undefined as publish (`options.publish !== false`), so a
    // create does need checking unless it explicitly asks for a draft.
    const wantsPublish = isEditMode ? options.publish === true : options.publish !== false;

    // Haiti and other non-Stripe markets are ungated at publish by design (KYC
    // lands at withdrawal), so skip the round trip entirely — that is the common
    // case, and it keeps event creation working offline for the main market.
    // The server re-decides this anyway; this only avoids asking when the answer
    // cannot be "no".
    const needsStripeGate = countrySupport(draftCountry)?.requiredProfile === 'stripe_connect';

    if (hasPaidTickets && wantsPublish && needsStripeGate) {
      let eligibility: { allowed?: boolean; reason?: string; retryable?: boolean } | null = null;
      try {
        eligibility = await backendJson(
          `/api/organizer/publish-eligibility?country=${encodeURIComponent(draftCountry)}`
        );
      } catch (err: any) {
        // Preflight itself failed (offline, server error). Don't strand the
        // organizer's work: saving a draft is always allowed, so fall back to
        // that rather than blocking, and say why.
        setConfirmVisible(false);
        showAlert(
          t('organizerCreateEventFlow.publishCheckFailed.title', { defaultValue: 'Could not check payout setup' }),
          err?.message ||
            t('organizerCreateEventFlow.publishCheckFailed.body', {
              defaultValue: "We couldn't confirm your payout account. Save as a draft and publish once you're back online.",
            })
        );
        return;
      }

      if (eligibility && eligibility.allowed === false) {
        setConfirmVisible(false);
        showAlert(
          t('organizerEarnings.stripeConnectRequired.title'),
          eligibility.reason || t('organizerEarnings.stripeConnectRequired.body'),
          canManagePayouts
            ? [
                { text: t('common.cancel'), style: 'cancel' },
                {
                  text: t('organizerEarnings.openPayoutSettings'),
                  onPress: () => (navigation as any).navigate('OrganizerPayoutSettings'),
                },
              ]
            : // A team member cannot fix this; the owner sets up payouts.
              [{ text: t('common.ok') }]
        );
        return;
      }
    }

    setSaving(true);
    // A photo that could not upload no longer blocks the save: the event is
    // saved without it and the success message says the photo needs adding again.
    let photoFailed = false;
    const saveOptions: SaveEventOptions = { ...options, onPhotoUploadFailed: () => { photoFailed = true; } };
    const withPhotoNote = (body: string) =>
      photoFailed ? `${body}\n\n${t('organizerCreateEventFlow.photoUploadFailed')}` : body;
    try {
      if (isEditMode && eventId) {
        // Update existing event: the flyer upload and every write finish (or
        // fail, or time out) BEFORE anything is said; only "Saved" leads away.
        // organizer_id never changes on edit; the id here only names uploads.
        await saveThenLeave({
          save: () => updateEvent(eventId, eventOrgId || userProfile.id, eventData, saveOptions),
          onSaved: () => {
            savedRef.current = true;
            clearSavedDraft();
            console.log('Event updated with ID:', eventId);
            setConfirmVisible(false);
            showAlert(
              t('common.success'),
              withPhotoNote(t('organizerCreateEventFlow.updateSuccessBody')),
              [{ text: t('common.ok'), onPress: () => navigation.goBack() }]
            );
          },
          onFailed: (error) => {
            console.error('Event update error:', error);
            setConfirmVisible(false);
            showAlert(t('common.error'), saveErrorMessage(error));
          },
        });
      } else {
        // Create new event
        const newEventId = await createEvent(eventOrgId || userProfile.id, eventData, saveOptions);
        savedRef.current = true;
        clearSavedDraft();
        console.log('Event created with ID:', newEventId);

        // Publish-first: the first event someone saves for THEMSELVES makes
        // them an organizer (owner, 2026-11-17). Before this, an attendee could
        // publish (SANTA PIANO) and then had no way into organizer mode to see
        // sales, scan or answer messages. Team members creating for someone
        // else's org, and existing organizers/admins, skip this.
        const firstEvent =
          userProfile.role === 'attendee' && (eventOrgId || userProfile.id) === userProfile.id;
        let nowOrganizer = false;
        if (firstEvent) {
          try {
            await backendJson('/api/account/become-organizer', { method: 'POST', body: JSON.stringify({}) });
            // The tab set is chosen from the profile, so it must say
            // "organizer" before the mode flips.
            await refreshUserProfile();
            nowOrganizer = true;
          } catch (e) {
            // Non-fatal: the event is saved. Profile > Host events retries.
            console.warn('become-organizer failed', e);
          }
        }

        setConfirmVisible(false);
        // After saving an event of their own from attendee mode, take the
        // person straight to the organizer side (owner, 2026-11-17), landing
        // on Events where it sits on top. The alert provider lives above the
        // navigator, so the message shows over the organizer side.
        const ownEvent = (eventOrgId || userProfile.id) === userProfile.id;
        const canOrganize =
          nowOrganizer || userProfile.role === 'organizer' || userProfile.role === 'admin';
        if (mode !== 'organizer' && ownEvent && canOrganize) {
          setMode('organizer', { landingTab: 'MyEvents' });
          showAlert(
            nowOrganizer ? t('organizerCreateEventFlow.firstEvent.title') : t('common.success'),
            withPhotoNote(
              nowOrganizer
                ? options.publish === false
                  ? t('organizerCreateEventFlow.firstEvent.draftBody')
                  : t('organizerCreateEventFlow.firstEvent.body')
                : options.publish === false
                  ? t('organizerCreateEventFlow.draftSuccessBody')
                  : t('organizerCreateEventFlow.createSuccessBody')
            ),
            [{ text: t('organizerCreateEventFlow.firstEvent.cta') }]
          );
        } else {
          showAlert(
            t('common.success'),
            withPhotoNote(
              options.publish === false
                ? t('organizerCreateEventFlow.draftSuccessBody')
                : t('organizerCreateEventFlow.createSuccessBody')
            ),
            [{ text: t('common.ok'), onPress: () => navigation.goBack() }]
          );
        }
      }
    } catch (error: any) {
      console.error('Event save error:', error);
      setConfirmVisible(false);
      showAlert(
        t('common.error'),
        saveErrorMessage(error),
        // Saved as a draft but not published: leave the composer, or a second
        // tap on create would save the event again.
        error?.draftSaved ? [{ text: t('common.ok'), onPress: () => navigation.goBack() }] : undefined
      );
    } finally {
      setSaving(false);
    }
  };

  // ── Per-tier options (behind a disclosure) ──────────────────────────────
  // Max per order, hidden, waitlist and duplicate — the web composer's tier
  // detail panel. Collapsed, the row reads back what is switched on, so a
  // configured tier is legible without opening it.
  const renderTierOptions = (index: number, tier: Tier) => {
    const open = !!tierOptionsOpen[index];
    const limitOn = tier.max_per_order !== undefined && tier.max_per_order !== '';
    const summary = [
      tier.hidden ? t('organizerCreateEventFlow.canvas.tierOptions.hiddenLabel') : null,
      limitOn && Number(tier.max_per_order) > 0
        ? t('organizerCreateEventFlow.canvas.tierOptions.maxLabel', { n: String(tier.max_per_order) })
        : null,
      tier.waitlist ? t('organizerCreateEventFlow.canvas.tierOptions.waitlistLabel') : null,
    ]
      .filter(Boolean)
      .join(' · ');
    const switchProps = {
      trackColor: { false: colors.border, true: colors.primary },
      thumbColor: colors.white,
      ios_backgroundColor: colors.border,
    };
    const step = (delta: number) => {
      const current = parseInt(tier.max_per_order || '0', 10) || 0;
      patchTier(index, { max_per_order: String(Math.min(999, Math.max(1, current + delta))) });
    };
    return (
      <>
        <TouchableOpacity
          style={styles.tierOptionsToggle}
          onPress={() => setTierOptionsOpen((prev) => ({ ...prev, [index]: !open }))}
          activeOpacity={0.7}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
        >
          <Ionicons name="options-outline" size={17} color={colors.textSecondary} />
          <Text style={styles.tierOptionsToggleText}>
            {open
              ? t('organizerCreateEventFlow.canvas.tierOptions.hide')
              : t('organizerCreateEventFlow.canvas.tierOptions.show')}
          </Text>
          <Text style={styles.tierOptionsSummary} numberOfLines={1}>
            {!open ? summary : ''}
          </Text>
          <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
        </TouchableOpacity>

        {open && (
          <View style={styles.tierOptionsPanel}>
            {/* Limit purchase quantity → max_per_order */}
            <View style={styles.tierOptionRow}>
              <View style={styles.settingTextCol}>
                <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.tierOptions.limitQty')}</Text>
              </View>
              <Switch
                value={limitOn}
                onValueChange={(v) => patchTier(index, { max_per_order: v ? '4' : '' })}
                accessibilityLabel={t('organizerCreateEventFlow.canvas.tierOptions.limitQty')}
                {...switchProps}
              />
            </View>
            {limitOn && (
              <View style={styles.tierOptionRow}>
                <Text style={[styles.stepperLabel, styles.flexOne]}>
                  {t('organizerCreateEventFlow.canvas.tierOptions.maxPerOrder')}
                </Text>
                <View style={styles.stepper}>
                  <TouchableOpacity
                    style={styles.stepperBtnOnRaised}
                    onPress={() => step(-1)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={t('a11y.decrease')}
                  >
                    <Ionicons name="remove" size={20} color={colors.text} />
                  </TouchableOpacity>
                  <TextInput
                    style={styles.stepperInput}
                    value={tier.max_per_order}
                    onChangeText={(text) => patchTier(index, { max_per_order: text.replace(/[^0-9]/g, '') })}
                    onEndEditing={() => {
                      if (!(Number(tier.max_per_order) > 0)) patchTier(index, { max_per_order: '1' });
                    }}
                    keyboardType="number-pad"
                    maxLength={3}
                    selectionColor={colors.primary}
                    accessibilityLabel={t('organizerCreateEventFlow.canvas.tierOptions.maxPerOrder')}
                  />
                  <TouchableOpacity
                    style={styles.stepperBtnOnRaised}
                    onPress={() => step(1)}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={t('a11y.increase')}
                  >
                    <Ionicons name="add" size={20} color={colors.text} />
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Hide this ticket → is_active: false */}
            <View style={styles.tierOptionRow}>
              <View style={styles.settingTextCol}>
                <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.tierOptions.hideTier')}</Text>
                <Text style={styles.settingHint}>{t('organizerCreateEventFlow.canvas.tierOptions.hideTierHint')}</Text>
              </View>
              <Switch
                value={!!tier.hidden}
                onValueChange={(v) => patchTier(index, { hidden: v })}
                accessibilityLabel={t('organizerCreateEventFlow.canvas.tierOptions.hideTier')}
                {...switchProps}
              />
            </View>

            {/* Per-tier waitlist → enable_waitlist */}
            <View style={styles.tierOptionRow}>
              <View style={styles.settingTextCol}>
                <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.tierOptions.waitlist')}</Text>
              </View>
              <Switch
                value={!!tier.waitlist}
                onValueChange={(v) => patchTier(index, { waitlist: v })}
                accessibilityLabel={t('organizerCreateEventFlow.canvas.tierOptions.waitlist')}
                {...switchProps}
              />
            </View>

            {/* Duplicate — a quiet action, not a switch. */}
            <TouchableOpacity
              style={styles.tierDuplicateRow}
              onPress={() => duplicateTier(index)}
              activeOpacity={0.75}
              accessibilityRole="button"
            >
              <Ionicons name="copy-outline" size={17} color={colors.text} />
              <Text style={styles.tierDuplicateText}>{t('organizerCreateEventFlow.canvas.tierOptions.duplicate')}</Text>
            </TouchableOpacity>
          </View>
        )}
      </>
    );
  };

  if (loadingEvent) {
    return (
      // Editing an event: the canvas's own header, then its flyer hero and
      // the first field rows as placeholders, instead of a spinner + caption.
      <View style={styles.container}>
        <SafeAreaView style={styles.safeArea}>
          <View style={styles.header}>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.goBack()}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">
              {t('organizerCreateEventFlow.headerEdit')}
            </Text>
            <View style={{ width: 24 }} />
          </View>
          <View style={{ paddingTop: 4, overflow: 'hidden', flex: 1 }}>
            <Skeleton aspectRatio={4 / 5} radius={FLYER_RADIUS} style={{ marginHorizontal: 16, marginBottom: 12 }} />
            <View style={styles.canvasPad}>
              <Skeleton width="70%" height={30} radius={4} style={{ marginBottom: 20 }} />
              {[0, 1, 2, 3].map((i) => (
                <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 }}>
                  <Skeleton width={20} height={20} radius={4} />
                  <Skeleton width={i % 2 ? '44%' : '58%'} height={14} radius={4} />
                </View>
              ))}
            </View>
          </View>
        </SafeAreaView>
      </View>
    );
  }

  const confirmExit = () => {
    showAlert(t('organizerCreateEventFlow.discardTitle'), t('organizerCreateEventFlow.discardBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('organizerCreateEventFlow.leave'),
        style: 'destructive',
        // "Your changes will be lost": a deliberate leave drops the saved draft
        // too. The autosave is for the app closing, not for this.
        onPress: () => {
          clearSavedDraft();
          navigation.goBack();
        },
      },
    ]);
  };

  // ── Two-tile entry chooser (create mode only, POSH IMG_1843) ─────────────
  if (!entryChosen) {
    return (
      <SafeAreaView style={styles.safeArea}>
        {/* Premium backdrop: a dark concert photo (bundled, 130KB) drifting
            slowly under a heavy canvas scrim, so the serif title stays crisp
            and the motion reads as atmosphere rather than content. */}
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Animated.Image
            source={require('../../assets/create-entry-bg.jpg')}
            style={[
              StyleSheet.absoluteFill,
              {
                width: undefined,
                height: undefined,
                transform: [
                  { scale: entryDrift.interpolate({ inputRange: [0, 1], outputRange: [1.08, 1.16] }) },
                  { translateY: entryDrift.interpolate({ inputRange: [0, 1], outputRange: [0, -14] }) },
                ],
              },
            ]}
            resizeMode="cover"
          />
          <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.background, opacity: 0.78 }]} />
          <LinearGradient
            colors={[withAlpha(colors.background, 0.2), withAlpha(colors.background, 0.9), colors.background]}
            locations={[0, 0.62, 1]}
            style={StyleSheet.absoluteFill}
          />
        </View>
        <View style={styles.wrapper}>
          <View style={styles.entryHeader}>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.goBack()}
              accessibilityRole="button"
              accessibilityLabel={t('common.back')}
            >
              <Ionicons name="chevron-back" size={26} color={colors.text} />
            </TouchableOpacity>
          </View>

          <View style={styles.entryBody}>
            <View style={styles.entryIntro}>
              <Text style={styles.entryKicker}>{t('organizerCreateEventFlow.entry.kicker')}</Text>
              <Text style={styles.entryTitle}>{t('organizerCreateEventFlow.entry.title')}</Text>
            </View>

            <View style={styles.entryTiles}>
              <TouchableOpacity
                style={styles.entryTile}
                activeOpacity={0.85}
                onPress={() => chooseMode('tickets')}
              >
                <View style={styles.entryTileIcon}>
                  <Ionicons name="pricetags-outline" size={24} color={colors.text} />
                </View>
                <View style={styles.entryTileText}>
                  <Text style={styles.entryTileLabel}>{t('organizerCreateEventFlow.entry.sellTitle')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.entryTile}
                activeOpacity={0.85}
                onPress={() => chooseMode('rsvp')}
              >
                <View style={styles.entryTileIcon}>
                  <Ionicons name="people-outline" size={24} color={colors.text} />
                </View>
                <View style={styles.entryTileText}>
                  <Text style={styles.entryTileLabel}>{t('organizerCreateEventFlow.entry.rsvpTitle')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.textTertiary} />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.entryTile}
                activeOpacity={0.85}
                onPress={() => chooseMode('door')}
              >
                <View style={styles.entryTileIcon}>
                  <Ionicons name="cash-outline" size={24} color={colors.text} />
                </View>
                <View style={styles.entryTileText}>
                  <Text style={styles.entryTileLabel}>{t('organizerCreateEventFlow.entry.doorTitle')}</Text>
                </View>
                <Ionicons name="chevron-forward" size={20} color={colors.textTertiary} />
              </TouchableOpacity>
            </View>

          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    // Plain View, deliberately NOT a KeyboardAvoidingView. The canvas used to be
    // wrapped in <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={-50}>
    // while the ScrollView below ALSO ran automaticallyAdjustKeyboardInsets. Two
    // keyboard-avoidance mechanisms fought over the same layout: the ScrollView
    // added a keyboard-sized contentInset.bottom (measured against the full-height
    // frame) at the same moment the KAV shrank that frame by keyboardHeight - 50.
    // On dismissal the inset was recomputed against the still-shrunken frame, so it
    // resolved to 0 overlap and the shrink/inset from the show pass survived —
    // leaving a scrollable void far past the end of the form that grew with every
    // focus/blur cycle ("scroll up infinitely" into empty black). iOS avoidance now
    // comes only from automaticallyAdjustKeyboardInsets, the same single-mechanism
    // pattern LoginScreen/SignupScreen settled on; Android keeps relying on the
    // window resize (the old KAV was already a no-op there, behavior={undefined}).
    <View style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <View style={styles.wrapper}>
          {/* Header: a solid canvas bar, in flow (TestFlight 2026-11-24, the
              owner circled the top). It used to float over the form on the
              blurred chrome, but inside the SafeAreaView that read as a second,
              lighter band under the status bar, and a teal chip scrolling
              beneath it smeared into a teal glow. Solid and in flow, the top is
              one clean black from the notch down and the form simply passes
              out of view under it. */}
          <View style={styles.header}>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={confirmExit}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <Ionicons name="close" size={24} color={colors.text} />
            </TouchableOpacity>
            <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">
              {isEditMode ? t('organizerCreateEventFlow.headerEdit') : t('organizerCreateEventFlow.headerCreate')}
            </Text>
            <View style={{ width: 24 }} />
          </View>

          {/* Single scrolling canvas */}
          <ScrollView
            ref={scrollRef}
            style={styles.content}
            // Bottom padding is exactly the pinned footer's measured height (plus a
            // small gap) so the last field clears the footer and nothing more. The
            // footer unmounts while the keyboard is up, so the pad drops with it —
            // no leftover empty band. automaticallyAdjustKeyboardInsets is the ONLY
            // keyboard-avoidance mechanism on this screen (see the wrapper comment):
            // it insets the bottom by the real keyboard overlap and undoes it on
            // dismiss, which keeps the scrollable area bounded by the form itself.
            contentContainerStyle={{
              // Reserve the overlay header's measured height so the first row
              // (the validation banner / flyer hero) doesn't start life hidden.
              paddingTop: 4,
              paddingBottom: isKeyboardVisible ? keyboardHeight + 24 : footerHeight + 24,
            }}
            keyboardShouldPersistTaps="handled"
            // A drag puts the keyboard away. Safe with the manual pad above: the
            // dismiss fires keyboardWillHide, which drops keyboardHeight to 0.
            keyboardDismissMode="on-drag"
            showsVerticalScrollIndicator={false}
            automaticallyAdjustKeyboardInsets={false}
          >
            {/* Validation banner — surfaces the count of failed fields when Save
                is blocked, so errors below the fold don't read as a dead button. */}
            {errorCount > 0 && (
              <View style={styles.errorBanner}>
                <Ionicons name="alert-circle" size={18} color={colors.error} />
                <Text style={styles.errorBannerText}>
                  {t('organizerCreateEventFlow.validation.fixErrors').replace('{n}', String(errorCount))}
                </Text>
              </View>
            )}

            {/* Flyer hero (POSH IMG_1847) */}
            {eventDraft.banner_image_url ? (
              <TouchableOpacity
                style={[
                  styles.flyerHero,
                  // Once the poster's real dimensions are known, size the panel to
                  // its true aspect so the image fills edge-to-edge (no letterbox).
                  posterAspect ? { aspectRatio: posterAspect } : null,
                ]}
                activeOpacity={0.9}
                onPress={() => setShowFlyerLibrary(true)}
              >
                {/* Contained (never cropped) on the plain canvas: the earlier
                    blurred-cover backdrop made the poster hard to read
                    (tester: "remove the overlay background behind the poster"). */}
                <Image
                  source={{ uri: eventDraft.banner_image_url }}
                  style={StyleSheet.absoluteFill}
                  contentFit="contain"
                  onLoad={(e) => {
                    const { width, height } = e.source ?? {};
                    if (width && height) {
                      // Clamp to [0.5, 1.6] so an extreme panorama/strip can't
                      // flatten or blow up the hero panel.
                      setPosterAspect(Math.min(1.6, Math.max(0.5, width / height)));
                    }
                  }}
                />
                {/* Top-only scrim keeps the Change-flyer pill readable without
                    dimming the whole poster. */}
                <LinearGradient
                  colors={['rgba(0,0,0,0.45)', 'rgba(0,0,0,0)']}
                  style={styles.flyerOverlay}
                />
                {/* One column of flyer actions (no fixed offsets, so a hidden
                    action never leaves a gap). Order: Replace, Templates,
                    Read, Adjust. */}
                <View style={styles.flyerActions} pointerEvents="box-none">
                  <View style={styles.changeFlyerPill}>
                    <Ionicons name="camera-outline" size={16} color={colors.white} />
                    <Text style={styles.changeFlyerText}>{t('organizerCreateEventFlow.canvas.replaceFlyer')}</Text>
                  </View>
                  <TouchableOpacity
                    style={styles.changeFlyerPill}
                    onPress={() => setShowPosterTemplates(true)}
                    accessibilityRole="button"
                  >
                    <Ionicons name="color-palette-outline" size={16} color={colors.white} />
                    <Text style={styles.changeFlyerText}>{t('posterTemplates.title')}</Text>
                  </TouchableOpacity>
                  {!flyerIsTemplate && (
                    <TouchableOpacity
                      style={styles.changeFlyerPill}
                      onPress={readFlyer}
                      disabled={flyerReading}
                      accessibilityRole="button"
                      accessibilityState={{ busy: flyerReading }}
                    >
                      {flyerReading ? (
                        <ActivityIndicator size="small" color={colors.white} />
                      ) : (
                        <Ionicons name="scan-outline" size={16} color={colors.white} />
                      )}
                      <Text style={styles.changeFlyerText}>
                        {flyerReading ? t('flyerRead.reading') : t('flyerRead.button')}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {canAdjustFlyer && (
                    <TouchableOpacity
                      style={styles.changeFlyerPill}
                      onPress={adjustFlyer}
                      disabled={adjustingFlyer}
                      accessibilityRole="button"
                      accessibilityLabel={t('organizerCreateEventFlow.canvas.adjustFlyer')}
                      accessibilityHint={t('organizerCreateEventFlow.canvas.adjustFlyerHint')}
                    >
                      {adjustingFlyer ? (
                        <ActivityIndicator size="small" color={colors.white} />
                      ) : (
                        <Ionicons name="crop-outline" size={16} color={colors.white} />
                      )}
                      <Text style={styles.changeFlyerText}>{t('organizerCreateEventFlow.canvas.adjustFlyer')}</Text>
                    </TouchableOpacity>
                  )}
                </View>
              </TouchableOpacity>
            ) : (
              // Empty poster frame: a turning mirror ball the poster goes into,
              // one light caption, a quiet library link. The whole 4:5 slab is
              // the upload target (TestFlight: "make it look almost like a
              // disco ball … the words are too heavy and big").
              <MirrorBallDropzone
                style={[styles.flyerHero, styles.flyerHeroEmpty]}
                label={t('organizerCreateEventFlow.canvas.flyerTitle')}
                linkLabel={t('organizerCreateEventFlow.canvas.browseLibrary')}
                onUpload={pickImage}
                onBrowse={() => setShowFlyerLibrary(true)}
                templateLabel={t('posterTemplates.cta')}
                onTemplate={() => setShowPosterTemplates(true)}
              />
            )}

            {/* Core inline fields */}
            <View style={styles.canvasPad}>
              <InlineTextRow
                colors={colors}
                placeholder={t('organizerCreateEventFlow.canvas.titlePlaceholder') + ' *'}
                value={eventDraft.title}
                onChangeText={(text) => updateDraft({ title: text })}
                error={!!errors.title}
                maxLength={100}
              />

              {/* Start and end: one native date-and-time sheet each
                  (components/organizer/DateTimeField). The end follows the start. */}
              <DateTimeField
                label={t('organizerCreateEventFlow.canvas.start')}
                title={t('dateTimeField.startTitle')}
                required
                value={startValue}
                onChange={changeStart}
                placeholder={t('organizerCreateEvent.schedule.selectDate')}
                error={!!errors.start}
              />
              <DateTimeField
                label={t('organizerCreateEventFlow.canvas.end')}
                title={t('dateTimeField.endTitle')}
                required
                value={endValue}
                onChange={changeEnd}
                minimumDate={startValue || undefined}
                initialValue={startValue ? defaultEndFor(startValue) : undefined}
                placeholder={t('organizerCreateEvent.schedule.selectDate')}
                helper={!endValue ? t('dateTimeField.endHelper') : undefined}
                error={!!errors.end}
              />
              {scheduleErrorKey && (
                <View style={styles.scheduleError}>
                  <Ionicons name="alert-circle" size={16} color={colors.error} />
                  <Text style={styles.scheduleErrorText}>{t(scheduleErrorKey)}</Text>
                </View>
              )}

              {/* National day: one quiet toggle, only when the date is near one. */}
              {!!eligibleNationalDay && (
                <View style={styles.settingRow}>
                  <Ionicons name="flag-outline" size={18} color={colors.textSecondary} />
                  <View style={styles.settingTextCol}>
                    <Text style={styles.onlineLabel}>
                      {t('organizerCreateEventFlow.canvas.nationalDay.label', { day: nationalDayLabel })}
                    </Text>
                  </View>
                  <Switch
                    value={eventDraft.national_day === eligibleNationalDay.eventTag}
                    onValueChange={(v) => updateDraft({ national_day: v ? eligibleNationalDay.eventTag : '' })}
                    trackColor={{ false: colors.border, true: colors.primary }}
                    thumbColor={colors.white}
                    ios_backgroundColor={colors.border}
                    accessibilityLabel={t('organizerCreateEventFlow.canvas.nationalDay.label', { day: nationalDayLabel })}
                  />
                </View>
              )}

              {/* Online event — kept compact, like the web composer. When on,
                  the venue, address and city fields step aside (country stays:
                  it still decides the currency and the payout rail). */}
              <View style={styles.settingRow}>
                <Ionicons name="globe-outline" size={18} color={colors.textSecondary} />
                <View style={styles.settingTextCol}>
                  <Text style={styles.onlineLabel}>{t('organizerCreateEventFlow.canvas.online.title')}</Text>
                </View>
                <Switch
                  value={eventDraft.is_online}
                  onValueChange={(v) => {
                    updateDraft({ is_online: v });
                    if (v) setCommuneListOpen(false);
                  }}
                  trackColor={{ false: colors.border, true: colors.primary }}
                  thumbColor={colors.white}
                  ios_backgroundColor={colors.border}
                  accessibilityLabel={t('organizerCreateEventFlow.canvas.online.title')}
                />
              </View>

              {!eventDraft.is_online && (
                <>
                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEvent.location.venueName') + ' *'}
                    value={eventDraft.venue_name}
                    onChangeText={(text) => updateDraft({ venue_name: text })}
                    error={!!errors.venue_name}
                  />
                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEvent.location.streetAddress')}
                    value={eventDraft.address}
                    onChangeText={(text) => updateDraft({ address: text })}
                  />
                </>
              )}

              {/* Country + City — kept minimal for Haiti (POSH omits them). */}
              <View style={styles.chipBlock}>
                <Text style={styles.chipLabel}>{t('organizerCreateEvent.location.country')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                  {orderedCountries.map((country: { code: string; name: string }) => (
                    <TouchableOpacity
                      key={country.code}
                      style={[styles.chip, selectedCountry === country.code && styles.chipActive]}
                      onPress={() => handleCountryChange(country.code)}
                    >
                      <Text style={[styles.chipText, selectedCountry === country.code && styles.chipTextActive]}>
                        {country.name}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
                {/* Which payout regime this country implies, said at the moment
                    of choice. The rule is enforced server-side at publish
                    (getRequiredPayoutProfileIdForEventCountry), so an organizer
                    who only holds the other region's profile would otherwise
                    build a whole event before discovering it can't be paid. */}
                <Text style={styles.payoutRegimeNote}>
                  {isHaiti
                    ? t('organizerCreateEventFlow.payoutRegime.haiti')
                    : t('organizerCreateEventFlow.payoutRegime.international')}
                </Text>
                {/* One connected account, one fixed country: an event abroad
                    still pays, but converts into that account's currency. */}
                {payoutCountryMismatch ? (
                  <Text style={styles.payoutMismatchNote}>
                    {t('organizerCreateEventFlow.payoutRegime.countryMismatch')
                      .replace('{event}', countryName(selectedCountry))
                      .replace('{account}', countryName(payoutCountryMismatch))}
                  </Text>
                ) : null}
              </View>

              {eventDraft.is_online ? null : isHaiti ? (
                <>
                  {/* Département → City (arrondissement) → Commune cascade (Haiti) */}
                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('organizerCreateEvent.location.department')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                      {HAITI_DEPARTMENTS.map((dep) => (
                        <TouchableOpacity
                          key={dep}
                          style={[styles.chip, department === dep && styles.chipActive]}
                          onPress={() => handleDepartmentChange(dep)}
                        >
                          <Text style={[styles.chipText, department === dep && styles.chipTextActive]}>
                            {dep}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  </View>

                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('organizerCreateEvent.location.city')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                      {haitiCities.map((c) => (
                        <TouchableOpacity
                          key={c.name}
                          style={[styles.chip, eventDraft.city === c.name && styles.chipActive]}
                          onPress={() => updateDraft({ city: c.name, commune: '' })}
                        >
                          <Text style={[styles.chipText, eventDraft.city === c.name && styles.chipTextActive]}>
                            {c.name}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  </View>

                  {/* Searchable commune — type to filter, tap a match, or free-text */}
                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEvent.location.communeSearchPlaceholder')}
                    value={eventDraft.commune}
                    onChangeText={(text) => {
                      updateDraft({ commune: text });
                      setCommuneListOpen(true);
                    }}
                    onFocus={() => setCommuneListOpen(true)}
                  />
                  {communeListOpen && communeSuggestions.length > 0 && (
                    <View style={styles.communeList}>
                      {communeSuggestions.map((c) => (
                        <TouchableOpacity
                          key={c}
                          style={styles.communeItem}
                          onPress={() => selectCommune(c)}
                        >
                          <Ionicons name="location-outline" size={15} color={colors.textSecondary} />
                          <Text style={styles.communeItemText}>{c}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </>
              ) : (
                <>
                  {/* Non-Haiti: flat city chips + free-text commune */}
                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('organizerCreateEvent.location.city')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                      {cities.map((city) => (
                        <TouchableOpacity
                          key={city}
                          style={[styles.chip, eventDraft.city === city && styles.chipActive]}
                          onPress={() => updateDraft({ city })}
                        >
                          <Text style={[styles.chipText, eventDraft.city === city && styles.chipTextActive]}>
                            {city}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </ScrollView>
                  </View>

                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEvent.location.communeOptional')}
                    value={eventDraft.commune}
                    onChangeText={(text) => updateDraft({ commune: text })}
                  />
                </>
              )}

              {/* Venue details: optional facts people ask before they come
                  (lib/venueDetails), shown on the event page. Folded behind
                  one quiet row so the composer does not grow; the row says
                  how many answers are set. What the place has, accessibility
                  and the setting describe a place, so an online event keeps
                  only the age and the dress code. */}
              <View style={styles.chipBlock}>
                <TouchableOpacity
                  style={styles.venueDetailsToggle}
                  onPress={() => setVenueDetailsOpen((v) => !v)}
                  activeOpacity={0.7}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: venueDetailsOpen }}
                >
                  <Text style={styles.chipLabel}>
                    {t('venueDetails.composerTitle')}
                    {venueDetailsCount(venueDetailsOf(eventDraft)) > 0
                      ? ` · ${t('venueDetails.selectedCount', { n: venueDetailsCount(venueDetailsOf(eventDraft)) })}`
                      : ''}
                  </Text>
                  <Ionicons name={venueDetailsOpen ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSecondary} />
                </TouchableOpacity>
                {venueDetailsOpen && (
                  <>
                    {!eventDraft.is_online && (
                      <>
                        {([
                          ['facilitiesLabel', VENUE_FACILITIES],
                          ['accessibilityLabel', VENUE_ACCESSIBILITY],
                        ] as const).map(([label, keys]) => (
                          <View key={label} style={styles.venueDetailsGroup}>
                            <Text style={styles.venueDetailsGroupLabel}>{t(`venueDetails.${label}`)}</Text>
                            <View style={[styles.chipScroll, styles.chipWrap]}>
                              {keys.map((k) => {
                                const selected = eventDraft.amenities.includes(k);
                                return (
                                  <TouchableOpacity
                                    key={k}
                                    style={[styles.chip, selected && styles.chipActive]}
                                    onPress={() =>
                                      updateDraft({
                                        amenities: selected
                                          ? eventDraft.amenities.filter((a) => a !== k)
                                          : amenityKeysOf([...eventDraft.amenities, k]),
                                      })
                                    }
                                    accessibilityRole="button"
                                    accessibilityState={{ selected }}
                                  >
                                    <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                                      {t(`venueDetails.amenities.${k}`)}
                                    </Text>
                                  </TouchableOpacity>
                                );
                              })}
                            </View>
                          </View>
                        ))}
                        <View style={[styles.chipScroll, styles.chipWrap]}>
                          {VENUE_SETTINGS.map((k) => {
                            const selected = eventDraft.venue_setting === k;
                            return (
                              <TouchableOpacity
                                key={k}
                                style={[styles.chip, selected && styles.chipActive]}
                                onPress={() => updateDraft({ venue_setting: selected ? null : k })}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                              >
                                <Text style={[styles.chipText, selected && styles.chipTextActive]}>{t(`venueDetails.settings.${k}`)}</Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </>
                    )}
                    <View style={[styles.chipScroll, styles.chipWrap]}>
                      {([null, ...AGE_POLICIES] as const).map((k) => {
                        const selected = eventDraft.age_policy === k;
                        return (
                          <TouchableOpacity
                            key={k ?? 'all'}
                            style={[styles.chip, selected && styles.chipActive]}
                            onPress={() => updateDraft({ age_policy: k })}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                          >
                            <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                              {k ? k : t('venueDetails.ages.all')}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <InlineTextRow
                      colors={colors}
                      placeholder={t('venueDetails.dressCodePlaceholder')}
                      value={eventDraft.dress_code || ''}
                      onChangeText={(text) => updateDraft({ dress_code: text.slice(0, DRESS_CODE_MAX) || null })}
                      maxLength={DRESS_CODE_MAX}
                    />
                  </>
                )}
              </View>

              {/* Category */}
              <View style={styles.chipBlock}>
                <Text style={styles.chipLabel}>{t('organizerCreateEvent.basics.category')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                  {CATEGORIES.map((cat) => (
                    <TouchableOpacity
                      key={cat}
                      style={[styles.chip, eventDraft.category === cat && styles.chipActive]}
                      onPress={() => updateDraft({ category: cat })}
                    >
                      <Text style={[styles.chipText, eventDraft.category === cat && styles.chipTextActive]}>
                        {getCategoryLabel(cat)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>

              {/* Occasion (lib/occasions): None, the one the date falls in
                  (dot), the one chosen, and More for the full list. */}
              {(() => {
                const suggested = suggestOccasion(eventDraft.start_date || null);
                const chosen = parseOccasion(eventDraft.occasion);
                const keys = occasionsOpen
                  ? [...(suggested ? [suggested] : []), ...OCCASION_KEYS.filter((k) => k !== suggested)]
                  : Array.from(new Set([suggested, chosen].filter((k): k is NonNullable<typeof k> => !!k)));
                return (
                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('occasions.label')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                      <TouchableOpacity
                        style={[styles.chip, !chosen && styles.chipActive]}
                        onPress={() => updateDraft({ occasion: '' })}
                        accessibilityState={{ selected: !chosen }}
                      >
                        <Text style={[styles.chipText, !chosen && styles.chipTextActive]}>{t('occasions.none')}</Text>
                      </TouchableOpacity>
                      {keys.map((k) => {
                        const on = chosen === k;
                        return (
                          <TouchableOpacity
                            key={k}
                            style={[styles.chip, styles.occasionChip, on && styles.chipActive]}
                            onPress={() => updateDraft({ occasion: on ? '' : k })}
                            accessibilityState={{ selected: on }}
                            accessibilityLabel={k === suggested ? `${occasionName(k, language)}, ${t('occasions.suggested')}` : occasionName(k, language)}
                          >
                            <OccasionIcon name={occasionByKey(k)!.icon} color={on ? colors.onPrimary : colors.textSecondary} />
                            <Text style={[styles.chipText, on && styles.chipTextActive]}>{occasionName(k, language)}</Text>
                            {k === suggested && <View style={[styles.occasionDot, on && { backgroundColor: colors.onPrimary }]} />}
                          </TouchableOpacity>
                        );
                      })}
                      <TouchableOpacity style={styles.occasionMore} onPress={() => setOccasionsOpen((v) => !v)}>
                        <Text style={styles.chipLabel}>{occasionsOpen ? t('occasions.less') : t('occasions.more')}</Text>
                      </TouchableOpacity>
                    </ScrollView>
                  </View>
                );
              })()}

              {/* The language(s) it is held in: optional, several allowed. */}
              <View style={styles.chipBlock}>
                <Text style={styles.chipLabel}>{t('eventLanguages.title')}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipScroll}>
                  {EVENT_LANGUAGES.map(({ code }) => {
                    const on = eventDraft.languages.includes(code);
                    return (
                      <TouchableOpacity
                        key={code}
                        style={[styles.chip, on && styles.chipActive]}
                        onPress={() =>
                          updateDraft({
                            languages: on
                              ? eventDraft.languages.filter((c) => c !== code)
                              : cleanEventLanguages([...eventDraft.languages, code]),
                          })
                        }
                        accessibilityRole="button"
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={[styles.chipText, on && styles.chipTextActive]}>{eventLanguageLabel(code)}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              </View>
            </View>

            {/* Additional Details */}
            <View style={styles.canvasPad}>
              <Text style={styles.sectionHeader}>{t('organizerCreateEventFlow.canvas.additionalDetails')}</Text>
              {/* Bold, italic and lists (lib/richText), saved as light markdown. */}
              <RichTextEditor
                placeholder={t('organizerCreateEventFlow.canvas.eventSummary')}
                value={eventDraft.description}
                onChangeText={(text) => updateDraft({ description: text })}
                maxLength={2000}
              />
            </View>

            {/* Tickets */}
            <View style={styles.canvasPad}>
              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionHeader}>{t('organizerCreateEventFlow.canvas.ticketsHeader')}</Text>
                {!eventDraft.is_rsvp && (!countryComingSoon || eventDraft.pay_at_door) && (
                  <TouchableOpacity
                    onPress={addTier}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    accessibilityRole="button"
                    accessibilityLabel={t('a11y.addTicketType')}
                  >
                    <Ionicons name="add-circle" size={26} color={colors.text} />
                  </TouchableOpacity>
                )}
              </View>

              {countryComingSoon && !eventDraft.pay_at_door && (
                <View style={styles.comingSoonNotice}>
                  <Ionicons name="time-outline" size={16} color={colors.textSecondary} />
                  <Text style={styles.comingSoonNoticeText}>
                    {t('organizerCreateEventFlow.canvas.paidComingSoon').replace(
                      '{country}',
                      countryName(selectedCountry)
                    )}
                  </Text>
                </View>
              )}

              {showStripePayoutNotice && (
                <View style={styles.stripeNotice}>
                  <Ionicons name="card-outline" size={18} color={colors.text} />
                  <View style={styles.stripeNoticeBody}>
                    <Text style={styles.stripeNoticeText}>
                      {t(
                        eventUsesStripeRail
                          ? 'organizerCreateEventFlow.canvas.stripePayoutNotice'
                          : 'organizerCreateEventFlow.canvas.haitiPayoutNotice'
                      )}
                    </Text>
                    {canManagePayouts ? (
                      <TouchableOpacity
                        onPress={() => (navigation as any).navigate('OrganizerPayoutSettings')}
                        hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      >
                        <Text style={styles.stripeNoticeCta}>
                          {t('organizerCreateEventFlow.canvas.stripePayoutCta')}
                        </Text>
                      </TouchableOpacity>
                    ) : (
                      <Text style={styles.stripeNoticeText}>{t('orgTeam.ownerSetsUpPayouts')}</Text>
                    )}
                  </View>
                </View>
              )}

              {(eventDraft.is_rsvp || (countryComingSoon && !eventDraft.pay_at_door)) ? (
                <>
                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEvent.rsvp.capLabel') + ' *'}
                    value={eventDraft.capacity}
                    onChangeText={(text) => updateDraft({ capacity: text.replace(/[^0-9]/g, '').slice(0, 7) })}
                    error={!!errors.capacity}
                    keyboardType="numeric"
                  />
                  {/* Several free types (Adults, Children...): the tickets canvas at 0. */}
                  <TouchableOpacity onPress={switchRsvpToTypes} hitSlop={8} style={styles.tierTypesLinkRow} accessibilityRole="button">
                    <Text style={styles.tierTypesLink}>{t('organizerCreateEventFlow.canvas.addTicketTypes')}</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  {eventDraft.pay_at_door && (
                    <Text style={styles.doorHint}>{t('organizerCreateEventFlow.canvas.doorHint')}</Text>
                  )}
                  {/* Currency control — derives from the selected country.
                      Multi-currency markets (HT → HTG/USD) get a chooser; single-
                      currency markets (US→USD, CA→CAD, FR→EUR) show a fixed label. */}
                  {(() => {
                    const allowed = currenciesForCountry(selectedCountry);
                    const options = allowed.length
                      ? allowed
                      : [defaultCurrencyForCountry(selectedCountry)];
                    if (options.length <= 1) {
                      return (
                        <View style={styles.currencyRow}>
                          <View style={[styles.currencyButton, styles.currencyButtonActive]}>
                            <Text style={[styles.currencyText, styles.currencyTextActive]}>
                              {options[0]}
                            </Text>
                          </View>
                        </View>
                      );
                    }
                    return (
                      <View style={styles.currencyRow}>
                        {options.map((cur) => (
                          <TouchableOpacity
                            key={cur}
                            style={[styles.currencyButton, eventDraft.currency === cur && styles.currencyButtonActive]}
                            onPress={() => updateDraft({ currency: cur })}
                          >
                            <Text style={[styles.currencyText, eventDraft.currency === cur && styles.currencyTextActive]}>
                              {cur}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    );
                  })()}

                  {/* Ready-made types (lib/ticketTypes): one quiet row of chips. */}
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={styles.tierSetRow}
                    keyboardShouldPersistTaps="handled"
                  >
                    <Text style={styles.tierSetLabel}>{t('organizerCreateEventFlow.canvas.ticketTypes')}</Text>
                    {TIER_SETS.map((set) => (
                      <TouchableOpacity
                        key={set.key}
                        style={styles.tierSetChip}
                        onPress={() => applyTierSet(set)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.tierSetChipText}>{tierSetLabel(set, language)}</Text>
                      </TouchableOpacity>
                    ))}
                  </ScrollView>

                  {eventDraft.ticket_tiers.map((tier, index) => {
                    // Free = price parses to exactly 0 (blank price is "not set").
                    const isFree = parseFloat(tier.price) === 0;
                    return (
                    <View key={index} style={styles.tierCard}>
                      <View style={styles.tierHeader}>
                        <View style={styles.tierTitleRow}>
                          <Text style={styles.tierTitle}>
                            {t('organizerCreateEvent.tickets.tier')} {index + 1}
                          </Text>
                          {/* A hidden tier says so on the card itself — a dot and
                              a label, never a filled pill. */}
                          {!!tier.hidden && (
                            <StatusChip
                              status="neutral"
                              label={t('organizerCreateEventFlow.canvas.tierOptions.hiddenLabel')}
                            />
                          )}
                        </View>
                        {eventDraft.ticket_tiers.length > 1 && (
                          <TouchableOpacity
                            onPress={() => removeTier(index)}
                            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                            accessibilityRole="button"
                            accessibilityLabel={t('a11y.removeTicketType')}
                          >
                            <Ionicons name="trash-outline" size={18} color={colors.error} />
                          </TouchableOpacity>
                        )}
                      </View>

                      <InlineTextRow
                        colors={colors}
                        placeholder={t('organizerCreateEvent.tickets.tierName') + ' *'}
                        value={tier.name}
                        onChangeText={(text) => updateTier(index, 'name', text)}
                        error={!!errors[`tier_${index}_name`]}
                      />

                      {/* Free-ticket toggle — teal on-state (semantic) */}
                      <View style={styles.tierToggleRow}>
                        <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.freeTicket')}</Text>
                        <Switch
                          value={isFree}
                          onValueChange={(v) => toggleFreeTier(index, v)}
                          trackColor={{ false: colors.border, true: colors.primary }}
                          thumbColor={colors.white}
                          ios_backgroundColor={colors.border}
                        />
                      </View>

                      <View style={styles.tierSplit}>
                        {/* Price hidden while free; shows a static "Free" chip instead. */}
                        <View style={styles.tierSplitCell}>
                          {isFree ? (
                            <View style={styles.tierStaticRow}>
                              <Text style={styles.tierStaticText}>
                                {getCurrencySymbol()} 0
                              </Text>
                            </View>
                          ) : (
                            <InlineTextRow
                              colors={colors}
                              placeholder={`${eventDraft.pay_at_door ? t('organizerCreateEventFlow.canvas.doorPriceLabel') : t('organizerCreateEvent.tickets.price')} (${getCurrencySymbol()}) *`}
                              value={tier.price}
                              onChangeText={(text) => updateTier(index, 'price', text)}
                              error={!!errors[`tier_${index}_price`]}
                              keyboardType="numeric"
                            />
                          )}
                        </View>
                        {/* Quantity hidden while unlimited; shows "Unlimited" instead. */}
                        <View style={styles.tierSplitCell}>
                          {tier.unlimited ? (
                            <View style={styles.tierStaticRow}>
                              <Text style={styles.tierStaticText}>
                                {t('organizerCreateEventFlow.canvas.unlimitedLabel')}
                              </Text>
                            </View>
                          ) : (
                            <InlineTextRow
                              colors={colors}
                              placeholder={t('organizerCreateEvent.tickets.quantity') + ' *'}
                              value={tier.quantity}
                              onChangeText={(text) => updateTier(index, 'quantity', text)}
                              error={!!errors[`tier_${index}_quantity`]}
                              keyboardType="numeric"
                            />
                          )}
                        </View>
                      </View>
                      {/* Live: a paid price below the market minimum (US/CA 2.00,
                          FR 1.00 EUR). Free (0) and Haiti are never flagged. */}
                      {!eventDraft.pay_at_door && isBelowMinPaidPrice(tier.price, eventDraft.country) && (
                        <View style={styles.scheduleError}>
                          <Ionicons name="alert-circle" size={16} color={colors.error} />
                          <Text style={styles.scheduleErrorText}>{minPriceMessage()}</Text>
                        </View>
                      )}
                      {/* Live, not only on Save: a tier can't drop below what it
                          has already sold. */}
                      {!tier.unlimited &&
                        isQuantityBelowSold(parseInt(tier.quantity || '0', 10), tier.sold_quantity || 0) && (
                          <View style={styles.scheduleError}>
                            <Ionicons name="alert-circle" size={16} color={colors.error} />
                            <Text style={styles.scheduleErrorText}>
                              {t('organizerCreateEventFlow.validation.tierQuantityBelowSold').replace(
                                '{sold}',
                                String(tier.sold_quantity || 0)
                              )}
                            </Text>
                          </View>
                        )}

                      {/* Unlimited-quantity toggle — teal on-state (semantic) */}
                      <View style={styles.tierToggleRow}>
                        <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.unlimitedQty')}</Text>
                        <Switch
                          value={tier.unlimited}
                          onValueChange={(v) => toggleUnlimitedTier(index, v)}
                          trackColor={{ false: colors.border, true: colors.primary }}
                          thumbColor={colors.white}
                          ios_backgroundColor={colors.border}
                        />
                      </View>

                      <InlineTextRow
                        colors={colors}
                        placeholder={t('organizerCreateEventFlow.canvas.ticketDescription')}
                        value={tier.description}
                        onChangeText={(text) => updateTier(index, 'description', text)}
                        multiline
                        compact
                        maxLength={500}
                      />

                      {/* Sale period — optional per-tier on-sale window (teal on-state) */}
                      <View style={styles.tierToggleRow}>
                        <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.salePeriod')}</Text>
                        <Switch
                          value={isSalePeriodOpen(index, tier)}
                          onValueChange={(v) => toggleSalePeriod(index, v)}
                          trackColor={{ false: colors.border, true: colors.primary }}
                          thumbColor={colors.white}
                          ios_backgroundColor={colors.border}
                        />
                      </View>

                      {isSalePeriodOpen(index, tier) && (
                        <>
                          <InlineDateTimeRow
                            colors={colors}
                            label={t('organizerCreateEventFlow.canvas.salesStart')}
                            dateText={formatSaleDate(tier.sale_start)}
                            timeText={formatSaleTime(tier.sale_start)}
                            timePlaceholder={t('organizerCreateEvent.schedule.selectTime')}
                            datePlaceholder={t('organizerCreateEvent.schedule.selectDate')}
                            onPressDate={() => openSalePicker(index, 'start', 'date')}
                            onPressTime={() => openSalePicker(index, 'start', 'time')}
                            error={!!errors[`tier_${index}_sale`]}
                          />
                          <InlineDateTimeRow
                            colors={colors}
                            label={t('organizerCreateEventFlow.canvas.salesEnd')}
                            dateText={formatSaleDate(tier.sale_end)}
                            timeText={formatSaleTime(tier.sale_end)}
                            timePlaceholder={t('organizerCreateEvent.schedule.selectTime')}
                            datePlaceholder={t('organizerCreateEvent.schedule.selectDate')}
                            onPressDate={() => openSalePicker(index, 'end', 'date')}
                            onPressTime={() => openSalePicker(index, 'end', 'time')}
                            error={!!errors[`tier_${index}_sale`]}
                          />
                          {!!errors[`tier_${index}_sale`] && (
                            <View style={styles.scheduleError}>
                              <Ionicons name="alert-circle" size={16} color={colors.error} />
                              <Text style={styles.scheduleErrorText}>{errors[`tier_${index}_sale`]}</Text>
                            </View>
                          )}
                        </>
                      )}
                      {/* The default, said out loud (lib/tierSalesEnd): with no
                          sales end the ticket sells until the event ends. */}
                      <Text style={[styles.settingHint, { marginTop: 6 }]}>
                        {t('organizerCreateEventFlow.canvas.salesEndHint')}
                      </Text>

                      {/* Validity period — optional per-tier entry-admission window
                          (distinct from the sale window; teal on-state) */}
                      <View style={styles.tierToggleRow}>
                        <Text style={styles.tierToggleLabel}>{t('organizerCreateEventFlow.canvas.validityPeriod')}</Text>
                        <Switch
                          value={isValidityPeriodOpen(index, tier)}
                          onValueChange={(v) => toggleValidityPeriod(index, v)}
                          trackColor={{ false: colors.border, true: colors.primary }}
                          thumbColor={colors.white}
                          ios_backgroundColor={colors.border}
                        />
                      </View>

                      {isValidityPeriodOpen(index, tier) && (
                        <>
                          <InlineDateTimeRow
                            colors={colors}
                            label={t('organizerCreateEventFlow.canvas.validFrom')}
                            dateText={formatSaleDate(tier.valid_from)}
                            timeText={formatSaleTime(tier.valid_from)}
                            timePlaceholder={t('organizerCreateEvent.schedule.selectTime')}
                            datePlaceholder={t('organizerCreateEvent.schedule.selectDate')}
                            onPressDate={() => openSalePicker(index, 'validStart', 'date')}
                            onPressTime={() => openSalePicker(index, 'validStart', 'time')}
                            error={!!errors[`tier_${index}_validity`]}
                          />
                          <InlineDateTimeRow
                            colors={colors}
                            label={t('organizerCreateEventFlow.canvas.validUntil')}
                            dateText={formatSaleDate(tier.valid_until)}
                            timeText={formatSaleTime(tier.valid_until)}
                            timePlaceholder={t('organizerCreateEvent.schedule.selectTime')}
                            datePlaceholder={t('organizerCreateEvent.schedule.selectDate')}
                            onPressDate={() => openSalePicker(index, 'validEnd', 'date')}
                            onPressTime={() => openSalePicker(index, 'validEnd', 'time')}
                            error={!!errors[`tier_${index}_validity`]}
                          />
                          {!!errors[`tier_${index}_validity`] && (
                            <View style={styles.scheduleError}>
                              <Ionicons name="alert-circle" size={16} color={colors.error} />
                              <Text style={styles.scheduleErrorText}>{errors[`tier_${index}_validity`]}</Text>
                            </View>
                          )}
                        </>
                      )}

                      {renderTierOptions(index, tier)}
                    </View>
                    );
                  })}

                  <TouchableOpacity style={styles.addTierRow} onPress={addTier}>
                    <Ionicons name="add" size={20} color={colors.text} />
                    <Text style={styles.addTierText}>{t('organizerCreateEventFlow.canvas.addTicketType')}</Text>
                  </TouchableOpacity>

                  {/* WAITLIST — in plain sight under the tickets and their
                      quantities. It lived only in each ticket's collapsed
                      options. This switch sets it for every ticket; a
                      ticket's own options can still differ. */}
                  <View style={styles.settingRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={styles.settingLabel}>{t('organizerCreateEventFlow.canvas.tierOptions.waitlist')}</Text>
                      <Text style={styles.settingHint}>{t('organizerCreateEventFlow.canvas.waitlistAllHint')}</Text>
                    </View>
                    <Switch
                      value={eventDraft.ticket_tiers.length > 0 && eventDraft.ticket_tiers.every((tier) => !!tier.waitlist)}
                      onValueChange={(v) =>
                        updateDraft({ ticket_tiers: eventDraft.ticket_tiers.map((tier) => ({ ...tier, waitlist: v })) })
                      }
                      accessibilityLabel={t('organizerCreateEventFlow.canvas.tierOptions.waitlist')}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                      ios_backgroundColor={colors.border}
                    />
                  </View>

                  {/* ADD-ONS — paid extras sold with the tickets (lib/addOns). */}
                  {addOnsAllowed && (
                    <View style={{ marginTop: 16 }}>
                      <AddOnsEditor
                        value={eventDraft.add_ons}
                        onChange={(add_ons) => updateDraft({ add_ons })}
                        tiers={eventDraft.ticket_tiers.map((tier) => ({ id: tier.id, key: (tier as any).key, name: tier.name }))}
                        currency={eventDraft.currency || 'HTG'}
                        zone={draftZone}
                      />
                    </View>
                  )}

                  {/* WHO PAYS THE SERVICE FEE — only meaningful once something
                      costs money (web parity). */}
                  {hasPaidTier && (
                    <FeeIncidenceCard
                      country={selectedCountry}
                      currency={eventDraft.currency}
                      feeIncidence={eventDraft.fee_incidence}
                      paidPrices={eventDraft.ticket_tiers
                        .map((tier) => parseFloat(tier.price))
                        .filter((p) => Number.isFinite(p) && p > 0)}
                      onChange={(fee_incidence) => updateDraft({ fee_incidence })}
                    />
                  )}

                  {/* Refund policy (paid tickets) and the event-wide capacity across ticket types. */}
                  <RefundCapacityCard
                    showPolicy={hasPaidTier && !eventDraft.pay_at_door}
                    draft={eventDraft.refund_draft}
                    onDraftChange={(refund_draft) => {
                      refundTouchedRef.current = true;
                      updateDraft({ refund_draft });
                    }}
                    capacity={eventDraft.capacity_total}
                    onCapacityChange={(capacity_total) => updateDraft({ capacity_total })}
                    ticketsSold={ticketsSoldRef.current}
                  />
                </>
              )}
            </View>

            {/* Lineup — artists, hosts, DJs and special guests (`guestlist`). */}
            <View style={styles.canvasPad}>
              <LineupEditor value={eventDraft.lineup} onChange={(lineup) => updateDraft({ lineup })} />
            </View>

            {/* ── Advanced settings disclosure (POSH Show/Hide advanced settings) ── */}
            <View style={styles.canvasPad}>
              <TouchableOpacity
                style={styles.advancedToggle}
                activeOpacity={0.7}
                onPress={() => setAdvancedOpen((v) => !v)}
              >
                <Text style={styles.advancedToggleText}>
                  {advancedOpen
                    ? t('organizerCreateEventFlow.canvas.advancedHide')
                    : t('organizerCreateEventFlow.canvas.advancedShow')}
                </Text>
                <Ionicons
                  name={advancedOpen ? 'chevron-up' : 'chevron-down'}
                  size={18}
                  color={colors.textSecondary}
                />
              </TouchableOpacity>

              {advancedOpen && (
                <>
                  {/* Repeats — recurring-event generator (create-only; hidden in edit) */}
                  {!isEditMode && (
                    <View style={styles.repeatBlock}>
                      <Text style={styles.chipLabel}>{t('organizerCreateEventFlow.canvas.repeats')}</Text>
                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={styles.chipScroll}
                      >
                        {RECURRENCE_OPTIONS.map((opt) => (
                          <TouchableOpacity
                            key={opt.value}
                            style={[styles.chip, eventDraft.recurrence === opt.value && styles.chipActive]}
                            onPress={() => updateDraft({ recurrence: opt.value })}
                          >
                            <Text style={[styles.chipText, eventDraft.recurrence === opt.value && styles.chipTextActive]}>
                              {t(opt.labelKey)}
                            </Text>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>

                      {eventDraft.recurrence !== 'none' && (
                        <>
                          {/* Repeat mode: by Count vs Until a date (only one active) */}
                          <View style={styles.currencyRow}>
                            <TouchableOpacity
                              style={[styles.currencyButton, recurrenceMode === 'count' && styles.currencyButtonActive]}
                              onPress={() => { setRecurrenceMode('count'); updateDraft({ recurrence_end_date: '' }); }}
                            >
                              <Text style={[styles.currencyText, recurrenceMode === 'count' && styles.currencyTextActive]}>
                                {t('organizerCreateEventFlow.canvas.repeatByCount')}
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              style={[styles.currencyButton, recurrenceMode === 'until' && styles.currencyButtonActive]}
                              onPress={() => setRecurrenceMode('until')}
                            >
                              <Text style={[styles.currencyText, recurrenceMode === 'until' && styles.currencyTextActive]}>
                                {t('organizerCreateEventFlow.canvas.repeatUntil')}
                              </Text>
                            </TouchableOpacity>
                          </View>

                          {recurrenceMode === 'count' ? (
                            <>
                              {/* Number of dates stepper (clamped 2–52) */}
                              <View style={styles.stepperRow}>
                                <Text style={styles.stepperLabel}>{t('organizerCreateEventFlow.canvas.repeatCount')}</Text>
                                <View style={styles.stepper}>
                                  <TouchableOpacity
                                    style={styles.stepperBtn}
                                    onPress={() => updateDraft({ recurrence_count: Math.max(2, eventDraft.recurrence_count - 1) })}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('a11y.decrease')}
                                  >
                                    <Ionicons name="remove" size={20} color={colors.text} />
                                  </TouchableOpacity>
                                  <Text style={styles.stepperValue}>{eventDraft.recurrence_count}</Text>
                                  <TouchableOpacity
                                    style={styles.stepperBtn}
                                    onPress={() => updateDraft({ recurrence_count: Math.min(52, eventDraft.recurrence_count + 1) })}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('a11y.increase')}
                                  >
                                    <Ionicons name="add" size={20} color={colors.text} />
                                  </TouchableOpacity>
                                </View>
                              </View>
                              <View style={styles.infoRow}>
                                <Ionicons name="repeat-outline" size={16} color={colors.textSecondary} />
                                <Text style={styles.infoText}>
                                  {t('organizerCreateEventFlow.canvas.repeatHint').replace('{n}', String(eventDraft.recurrence_count))}
                                </Text>
                              </View>
                            </>
                          ) : (
                            <>
                              {/* Until-date picker → recurrence_end_date */}
                              <InlineDateTimeRow
                                colors={colors}
                                label={t('organizerCreateEventFlow.canvas.repeatUntil')}
                                dateText={eventDraft.recurrence_end_date}
                                timeText=""
                                timePlaceholder=""
                                onPressDate={() => { closeAllPickers(); Keyboard.dismiss(); setShowRecurrenceEndDate(true); }}
                                onPressTime={() => { closeAllPickers(); Keyboard.dismiss(); setShowRecurrenceEndDate(true); }}
                              />
                              <View style={styles.infoRow}>
                                <Ionicons name="repeat-outline" size={16} color={colors.textSecondary} />
                                <Text style={styles.infoText}>
                                  {t('organizerCreateEventFlow.canvas.repeatUntilHint')}
                                </Text>
                              </View>
                            </>
                          )}
                        </>
                      )}
                    </View>
                  )}

                  {/* Apply-to-series — edit mode only, shown when the event is
                      part of a recurring series (has a series_id). */}
                  {isEditMode && !!seriesId && (
                    <View style={styles.settingRow}>
                      <View style={styles.settingTextCol}>
                        <Text style={styles.settingLabel}>{t('organizerCreateEventFlow.canvas.applyToSeries')}</Text>
                      </View>
                      <Switch
                        value={applyToSeries}
                        onValueChange={setApplyToSeries}
                        trackColor={{ false: colors.border, true: colors.primary }}
                        thumbColor={colors.white}
                        ios_backgroundColor={colors.border}
                      />
                    </View>
                  )}

                  {/* Visibility (lib/eventVisibility), stored as show_on_explore:
                      Public, or Unlisted = link only (off Home and its rails,
                      Discover, Search, categories and the public profile). */}
                  <View style={[styles.settingRow, { flexDirection: 'column', alignItems: 'stretch' }]}>
                    <Text style={styles.settingLabel}>{t('eventVisibility.label')}</Text>
                    <View accessibilityRole="radiogroup" style={[styles.chipScroll, styles.chipWrap]}>
                      {(['public', 'unlisted'] as const).map((v) => {
                        const selected = (v === 'unlisted') === !eventDraft.show_on_explore;
                        return (
                          <TouchableOpacity
                            key={v}
                            style={[styles.chip, selected && styles.chipActive]}
                            onPress={() => updateDraft({ show_on_explore: v === 'public' })}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                          >
                            <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                              {t(v === 'public' ? 'eventVisibility.public' : 'eventVisibility.unlisted')}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    <Text style={styles.settingHint}>
                      {t(eventDraft.show_on_explore ? 'eventVisibility.publicHint' : 'eventVisibility.unlistedHint')}
                    </Text>
                  </View>

                  {/* Promo video link */}
                  <InlineTextRow
                    colors={colors}
                    placeholder={t('organizerCreateEventFlow.canvas.promoVideo')}
                    value={eventDraft.video_url}
                    onChangeText={(text) => updateDraft({ video_url: text })}
                    keyboardType="url"
                    autoCapitalize="none"
                  />

                  {/* Describe the flyer: what a screen reader says for the
                      poster (lib/posterAlt). Empty = built from the facts. */}
                  {!!eventDraft.banner_image_url && (
                    <InlineTextRow
                      colors={colors}
                      placeholder={t('a11y.posterAltPlaceholder')}
                      value={eventDraft.poster_alt}
                      onChangeText={(text) => updateDraft({ poster_alt: text })}
                      multiline
                      compact
                      maxLength={POSTER_ALT_MAX}
                      autoCapitalize="sentences"
                      autoCorrect
                    />
                  )}

                  {/* Song — a real Spotify search; degrades to pasting a link
                      when /api/spotify/search has no credentials. */}
                  <SpotifySongPicker
                    colors={colors}
                    value={eventDraft.spotify_url}
                    onChange={(url) => updateDraft({ spotify_url: url })}
                  />

                  {/* Guest list visibility — faces / count / hidden, picked
                      against a preview of the row, as on the web composer. */}
                  <GuestlistVisibilityPicker
                    colors={colors}
                    value={eventDraft.guestlist_visibility}
                    onChange={(v) => updateDraft({ guestlist_visibility: v })}
                  />
                  {eventDraft.guestlist_visibility !== 'hidden' && (
                    <View style={styles.settingRow}>
                      <View style={styles.settingTextCol}>
                        <Text style={styles.settingLabel}>{t('organizerCreateEventFlow.canvas.showGoingCount')}</Text>
                      </View>
                      <Switch
                        value={eventDraft.show_going_count}
                        onValueChange={(v) => updateDraft({ show_going_count: v })}
                        trackColor={{ false: colors.border, true: colors.primary }}
                        thumbColor={colors.white}
                        ios_backgroundColor={colors.border}
                      />
                    </View>
                  )}

                  {/* Password protection — gate ticketing behind an access code.
                      The code is hashed on save (never stored in plaintext). */}
                  <View style={styles.settingRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={styles.settingLabel}>{t('organizerCreateEventFlow.canvas.passwordProtect')}</Text>
                    </View>
                    <Switch
                      value={eventDraft.is_password_protected}
                      onValueChange={(v) => updateDraft({ is_password_protected: v })}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                      ios_backgroundColor={colors.border}
                    />
                  </View>

                  {eventDraft.is_password_protected && (
                    <>
                      <InlineTextRow
                        colors={colors}
                        placeholder={
                          isEditMode && storedProtectedRef.current
                            ? t('organizerCreateEventFlow.canvas.accessCodeEditPlaceholder')
                            : t('organizerCreateEventFlow.canvas.accessCode')
                        }
                        value={eventDraft.access_code}
                        onChangeText={(text) => updateDraft({ access_code: text })}
                        error={!!errors.access_code}
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      {!!errors.access_code && (
                        <Text style={styles.scheduleErrorText}>{errors.access_code}</Text>
                      )}
                    </>
                  )}

                  {/* Require approval: guests request, the organizer approves.
                      Disabled (with the reason) while any tier is paid. */}
                  <View style={styles.settingRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={styles.settingLabel}>{t('attendRequests.composer.requireApproval')}</Text>
                      {hasPaidTier ? (
                        <Text style={styles.settingHint}>{t('attendRequests.composer.requireApprovalPaid')}</Text>
                      ) : null}
                    </View>
                    <Switch
                      value={eventDraft.requires_approval && !hasPaidTier}
                      onValueChange={(v) => updateDraft({ requires_approval: v })}
                      disabled={hasPaidTier}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                      ios_backgroundColor={colors.border}
                    />
                  </View>

                  {/* Draws (docs/specs/draws-and-bonus-entries.md): how guests on
                      the list are chosen, and the winners' window. */}
                  {eventDraft.requires_approval && !hasPaidTier && (
                    <View style={styles.chipBlock}>
                      <Text style={styles.chipLabel}>{t('draws.composer.howChosen')}</Text>
                      <View style={[styles.chipScroll, { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }]}>
                        {(['host', 'draw'] as const).map((m) => {
                          const selected = eventDraft.selection_mode === m;
                          return (
                            <TouchableOpacity
                              key={m}
                              style={[styles.chip, selected && styles.chipActive]}
                              onPress={() => updateDraft({ selection_mode: m })}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                            >
                              <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                                {t(m === 'host' ? 'draws.composer.modeHost' : 'draws.composer.modeDraw')}
                              </Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                      <Text style={[styles.settingHint, { marginTop: 8 }]}>
                        {eventDraft.selection_mode === 'draw'
                          ? t('draws.composer.modeDrawHint', { max: BONUS_ENTRIES_MAX })
                          : t('draws.composer.modeHostHint')}
                      </Text>
                      {eventDraft.selection_mode === 'draw' && (
                        <>
                          <Text style={[styles.chipLabel, { marginTop: 16 }]}>{t('draws.composer.confirmWindow')}</Text>
                          <View style={[styles.chipScroll, { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }]}>
                            {DRAW_CONFIRM_HOURS_OPTIONS.map((h) => {
                              const selected = eventDraft.draw_confirm_hours === h;
                              return (
                                <TouchableOpacity
                                  key={h}
                                  style={[styles.chip, selected && styles.chipActive]}
                                  onPress={() => updateDraft({ draw_confirm_hours: h })}
                                  accessibilityRole="button"
                                  accessibilityState={{ selected }}
                                >
                                  <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                                    {t('draws.composer.hours', { count: h })}
                                  </Text>
                                </TouchableOpacity>
                              );
                            })}
                          </View>
                          <Text style={[styles.settingHint, { marginTop: 8 }]}>{t('draws.composer.confirmWindowHint')}</Text>
                          <View style={[styles.settingRow, { marginTop: 8 }]}>
                            <View style={styles.settingTextCol}>
                              <Text style={styles.settingLabel}>{t('draws.composer.showCount')}</Text>
                            </View>
                            <Switch
                              value={eventDraft.draw_show_count}
                              onValueChange={(v) => updateDraft({ draw_show_count: v })}
                              trackColor={{ false: colors.border, true: colors.primary }}
                              thumbColor={colors.white}
                              ios_backgroundColor={colors.border}
                            />
                          </View>
                        </>
                      )}
                    </View>
                  )}

                  {/* Family registration (lib/family): free events only. One person
                      registers up to N people, each with their own ticket. */}
                  <View style={styles.settingRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={styles.settingLabel}>{t('organizerCreateEvent.family.label')}</Text>
                      <Text style={styles.settingHint}>
                        {hasPaidTier || eventDraft.pay_at_door
                          ? t('organizerCreateEvent.family.freeOnly')
                          : t('organizerCreateEvent.family.hint')}
                      </Text>
                    </View>
                    <Switch
                      value={eventDraft.family_registration && !hasPaidTier && !eventDraft.pay_at_door}
                      onValueChange={(v) => updateDraft({ family_registration: v })}
                      disabled={hasPaidTier || eventDraft.pay_at_door}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                      ios_backgroundColor={colors.border}
                    />
                  </View>
                  {eventDraft.family_registration && !hasPaidTier && !eventDraft.pay_at_door && (
                    <View style={styles.chipBlock}>
                      <Text style={styles.chipLabel}>{t('organizerCreateEvent.family.upTo')}</Text>
                      <View style={[styles.chipScroll, { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }]}>
                        {[2, 3, 4, 5, 6, 7, 8].map((n) => {
                          const selected = eventDraft.family_max === n;
                          return (
                            <TouchableOpacity
                              key={n}
                              style={[styles.chip, selected && styles.chipActive]}
                              onPress={() => updateDraft({ family_max: n })}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                            >
                              <Text style={[styles.chipText, selected && styles.chipTextActive]}>{n}</Text>
                            </TouchableOpacity>
                          );
                        })}
                      </View>
                    </View>
                  )}

                  {/* Plus-ones: Off / 1 / 2 / 3, with the number guests really
                      get under the free-ticket cap (allowedPlusOnes). */}
                  {!(eventDraft.family_registration && !hasPaidTier && !eventDraft.pay_at_door) && (
                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('attendRequests.composer.plusOnes')}</Text>
                    <View style={[styles.chipScroll, { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 }]}>
                      {[0, 1, 2, 3].map((n) => {
                        const selected = eventDraft.plus_ones_max === n;
                        return (
                          <TouchableOpacity
                            key={n}
                            style={[styles.chip, selected && styles.chipActive]}
                            onPress={() => updateDraft({ plus_ones_max: n })}
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                          >
                            <Text style={[styles.chipText, selected && styles.chipTextActive]}>
                              {n === 0 ? t('attendRequests.composer.off') : `+${n}`}
                            </Text>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                    {eventDraft.plus_ones_max > effectivePlusOnes && (
                      <Text style={styles.settingHint}>
                        {t('attendRequests.composer.capNote', {
                          count: effectivePlusOnes,
                          cap: MAX_FREE_TICKETS_PER_PERSON,
                        })}
                      </Text>
                    )}
                  </View>
                  )}

                  {/* A name for every ticket, or one per order (Stephanie,
                      2026-12-02: per person by default, organizer's choice). */}
                  <View style={styles.settingRow}>
                    <View style={styles.settingTextCol}>
                      <Text style={styles.settingLabel}>{t('ticketNames.setting')}</Text>
                      <Text style={styles.settingHint}>{t('ticketNames.settingHint')}</Text>
                    </View>
                    <Switch
                      value={eventDraft.ticket_names !== 'per_order'}
                      onValueChange={(v) => updateDraft({ ticket_names: v ? 'per_ticket' : 'per_order' })}
                      trackColor={{ false: colors.border, true: colors.primary }}
                      thumbColor={colors.white}
                      ios_backgroundColor={colors.border}
                      accessibilityLabel={t('ticketNames.setting')}
                    />
                  </View>

                  {/* Registration questions (lib/registrationQuestions). */}
                  <View style={{ marginTop: 16, marginBottom: 8 }}>
                    <RegistrationQuestionsEditor
                      value={eventDraft.registration_questions}
                      onChange={(registration_questions) => updateDraft({ registration_questions })}
                      hasRegistrations={isEditMode}
                    />
                  </View>

                  {/* Poster theme — override the auto-picked gradient. Auto (default)
                      clears the override; a swatch pins that theme everywhere the
                      event's poster is rendered. */}
                  <View style={styles.chipBlock}>
                    <Text style={styles.chipLabel}>{t('organizerCreateEventFlow.canvas.posterTheme')}</Text>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.chipScroll}
                    >
                      {/* Auto chip — selected when no override is set */}
                      <TouchableOpacity
                        style={[styles.chip, eventDraft.theme_key === '' && styles.chipActive]}
                        onPress={() => updateDraft({ theme_key: '' })}
                      >
                        <Text style={[styles.chipText, eventDraft.theme_key === '' && styles.chipTextActive]}>
                          {t('organizerCreateEventFlow.canvas.posterThemeAuto')}
                        </Text>
                      </TouchableOpacity>

                      {/* One swatch per theme, rendered in that theme's gradient */}
                      {POSTER_THEME_KEYS.map((key, i) => {
                        const selected = eventDraft.theme_key === key;
                        const theme = resolvePosterTheme({ theme_key: key });
                        return (
                          <TouchableOpacity
                            key={key}
                            style={[styles.themeSwatch, selected && styles.themeSwatchSelected]}
                            activeOpacity={0.8}
                            onPress={() => updateDraft({ theme_key: key })}
                            accessibilityRole="radio"
                            accessibilityState={{ selected }}
                            accessibilityLabel={t('a11y.posterColour', { n: i + 1 })}
                          >
                            <LinearGradient
                              colors={theme.colors}
                              start={{ x: 0, y: 0 }}
                              end={{ x: 1, y: 1 }}
                              style={StyleSheet.absoluteFill}
                            />
                            {selected && (
                              <View style={styles.themeSwatchCheck}>
                                <Ionicons name="checkmark" size={16} color={colors.white} />
                              </View>
                            )}
                          </TouchableOpacity>
                        );
                      })}
                    </ScrollView>
                  </View>
                </>
              )}
            </View>
          </ScrollView>

          {/* Footer — persistent, hidden when keyboard is visible (POSH IMG_1848) */}
          {!isKeyboardVisible && (
            <View
              style={styles.footer}
              onLayout={(e) => setFooterHeight(e.nativeEvent.layout.height)}
            >
              <TouchableOpacity style={styles.backButton} onPress={confirmExit}>
                <Text style={styles.backButtonText}>{t('common.back')}</Text>
              </TouchableOpacity>
              <WhitePillCTA
                label={isEditMode ? t('organizerCreateEventFlow.updateEvent') : t('organizerCreateEventFlow.createEvent')}
                onPress={handleSave}
                disabled={saving}
                loading={saving}
                compact
                style={styles.footerCta}
              />
            </View>
          )}
        </View>
      </SafeAreaView>

      {/* iOS date/time picker modals (Android uses inline native dialogs below) */}
      {/* Shared per-tier sale/validity-window picker (iOS modal). One modal serves
          every tier — salePicker holds which tier/bound/mode is being edited. */}
      {renderPickerModal(
        salePicker !== null,
        salePicker?.field === 'end'
          ? t('organizerCreateEventFlow.canvas.salesEnd')
          : salePicker?.field === 'validStart'
          ? t('organizerCreateEventFlow.canvas.validFrom')
          : salePicker?.field === 'validEnd'
          ? t('organizerCreateEventFlow.canvas.validUntil')
          : t('organizerCreateEventFlow.canvas.salesStart'),
        getSalePickerValue(),
        salePicker?.mode || 'date',
        handleSalePickerChange,
        () => setSalePicker(null)
      )}
      {/* Android inline sale-window picker (auto-dismissing native dialog) */}
      {Platform.OS === 'android' && salePicker && (
        <DateTimePicker
          value={getSalePickerValue()}
          mode={salePicker.mode}
          is24Hour={false}
          display="default"
          onChange={handleSalePickerChange}
        />
      )}

      {/* Recurring "until date" picker → recurrence_end_date (create-only). */}
      {renderPickerModal(
        showRecurrenceEndDate,
        t('organizerCreateEventFlow.canvas.repeatUntil'),
        getDateValue(eventDraft.recurrence_end_date),
        'date',
        handleRecurrenceEndDateChange,
        () => setShowRecurrenceEndDate(false),
        eventDraft.start_date ? getDateValue(eventDraft.start_date) : undefined
      )}
      {Platform.OS === 'android' && showRecurrenceEndDate && (
        <DateTimePicker
          value={getDateValue(eventDraft.recurrence_end_date)}
          mode="date"
          display="default"
          onChange={handleRecurrenceEndDateChange}
          minimumDate={eventDraft.start_date ? getDateValue(eventDraft.start_date) : undefined}
        />
      )}

      {/* Confirmation-before-publish sheet with save-as-draft escape hatch */}
      <Modal
        visible={confirmVisible}
        transparent
        animationType="slide"
        onRequestClose={() => !saving && setConfirmVisible(false)}
      >
        <View style={styles.sheetBackdrop}>
          <TouchableOpacity
            style={StyleSheet.absoluteFill}
            activeOpacity={1}
            onPress={() => !saving && setConfirmVisible(false)}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          />
          <Animated.View style={[styles.sheet, confirmSwipe.sheetStyle, { paddingBottom: insets.bottom + 20 }]}>
            {/* Handle + title drag the sheet down; not while the save is running. */}
            <View {...(saving ? {} : confirmSwipe.panHandlers)}>
              <View style={styles.sheetHandle} />
              <Text style={styles.sheetTitle}>{t('organizerCreateEventFlow.confirm.title')}</Text>
            </View>
            <Text style={styles.sheetBody}>
              {eventDraft.recurrence !== 'none'
                ? t('organizerCreateEventFlow.canvas.repeatHint').replace('{n}', String(eventDraft.recurrence_count))
                : t('organizerCreateEventFlow.confirm.body')}
            </Text>
            {/* A team member publishes for the org: say which one. */}
            {!isEditMode && !activeOrg.isOwner && eventOrgId === activeOrg.orgId ? (
              <Text style={styles.sheetBody}>
                {t('orgTeam.publishingAs', {
                  org: activeOrg.orgName || t('orgTeam.unnamedOrg'),
                  role: t(`orgTeam.roles.${activeOrg.role}` as any),
                })}
              </Text>
            ) : null}

            <WhitePillCTA
              label={t('organizerCreateEventFlow.confirm.publish')}
              variant="paid"
              onPress={() => handleSubmit({ publish: true })}
              loading={saving}
              disabled={saving}
              style={styles.sheetPublish}
            />

            <TouchableOpacity
              style={styles.sheetDraft}
              disabled={saving}
              onPress={() => handleSubmit({ publish: false })}
            >
              <Text style={styles.sheetDraftText}>
                {t('organizerCreateEventFlow.confirm.saveDraft')}
              </Text>
            </TouchableOpacity>
          </Animated.View>
        </View>
      </Modal>
      <PosterTemplateSheet
        visible={showPosterTemplates}
        facts={posterFacts()}
        occasion={eventDraft.occasion}
        photo={
          // A holiday poster's photo is the template's, not the organizer's own.
          eventDraft.poster_template?.holiday
            ? null
            : eventDraft.poster_template?.photo || (eventDraft.poster_template ? null : eventDraft.banner_image_url)
        }
        onClose={() => setShowPosterTemplates(false)}
        onPick={(url, spec) => {
          updateDraft({ banner_image_url: url, poster_template: spec });
          setShowPosterTemplates(false);
        }}
      />
      <FlyerLibrarySheet
        visible={showFlyerLibrary}
        onClose={() => setShowFlyerLibrary(false)}
        onSelect={(f: SelectedFlyer) => updateDraft({ banner_image_url: f.url, poster_template: null })}
        onUpload={() => {
          setShowFlyerLibrary(false);
          // The picker waits for the sheet to finish sliding out or iOS drops it.
          setTimeout(pickImage, AFTER_ALERT_MS);
        }}
      />
    </View>
  );
}

/**
 * Corner radius of the flyer panel — `radius.poster` (4), the single brand radius
 * posh uses: the flyer reads as near-full-bleed artwork with a whisper of
 * rounding, not a soft capsule slab (the old 40 made the poster read as a
 * decorative blob instead of the event's actual artwork).
 */
const FLYER_RADIUS = radius.poster;

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  loadingContainer: {
    justifyContent: 'center',
    alignItems: 'center',
  },
  loadingText: {
    marginTop: 12,
    fontSize: 16,
    color: colors.textSecondary,
  },
  safeArea: {
    flex: 1,
    backgroundColor: colors.background,
  },
  wrapper: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
    minHeight: 48,
    backgroundColor: colors.background,
    zIndex: 2,
  },
  headerTitle: {
    // Serif screen title — the flow's screens speak in the same editorial
    // voice as the rest of the organizer surface (OrganizerScreenHeader).
    fontFamily: font.serif,
    fontSize: 20,
    lineHeight: 24,
    color: colors.text,
  },

  // ── Entry chooser (two big square tiles) ──
  entryHeader: {
    paddingHorizontal: 16,
    paddingTop: 8,
    paddingBottom: 8,
  },
  entryBody: {
    flex: 1,
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 28,
  },
  entryIntro: {
    gap: 12,
  },
  entryKicker: {
    fontSize: 12,
    letterSpacing: 2,
    color: colors.textTertiary,
  },
  entryTitle: {
    fontFamily: font.serif,
    fontSize: 40,
    lineHeight: 44,
    color: colors.text,
  },
  entryTiles: {
    gap: 12,
  },
  entryTile: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    borderRadius: RADIUS.xl,
    // Elevation is the brightness step alone — no box outline (tokens §canvas).
    backgroundColor: colors.surfaceRaised,
    paddingVertical: 18,
    paddingHorizontal: 18,
  },
  entryTileIcon: {
    width: 48,
    height: 48,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceMuted,
  },
  entryTileText: {
    flex: 1,
    gap: 3,
  },
  entryTileLabel: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
  },

  content: {
    flex: 1,
  },
  canvasPad: {
    // 16 — the same gutter the flyer hero, error banner and footer use, so
    // every hairline row starts on one shared left edge.
    paddingHorizontal: 16,
    paddingTop: 8,
  },

  // ── Flyer hero ──
  flyerHero: {
    // 4:5 portrait, the crop the event page hero and every poster card use.
    // Once a poster loads, the container takes the image's TRUE aspect (see
    // posterAspect) so nothing letterboxes in the preview.
    aspectRatio: 4 / 5,
    borderRadius: FLYER_RADIUS,
    marginHorizontal: 16,
    marginBottom: 12,
    overflow: 'hidden',
    // Pure canvas black so a contained (non-4:5) poster letterboxes invisibly
    // instead of sitting in a gray box.
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Empty frame: one quiet fill step above the canvas (MirrorBallDropzone).
  flyerHeroEmpty: {
    backgroundColor: colors.surface,
  },
  flyerOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 90,
  },
  // The column the flyer actions stack in (top-right of the poster).
  flyerActions: {
    position: 'absolute',
    top: 14,
    right: 14,
    alignItems: 'flex-end',
    gap: 8,
  },
  changeFlyerPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.button,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  changeFlyerText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.white,
  },

  // ── Section headers ──
  // Quiet sentence-case eyebrow (tokens type.sectionEyebrow / posh's muted
  // "Additional Details" / "Tickets" labels) — not a shouting uppercase band.
  sectionHeader: {
    fontSize: 13,
    fontWeight: '600',
    letterSpacing: 0.3,
    color: colors.textSecondary,
    marginTop: 20,
    marginBottom: 4,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },

  // ── Ready-made ticket types + pay-at-the-door hint (quiet, one 4px radius) ──
  tierSetRow: { alignItems: 'center', gap: 8, paddingVertical: 10 },
  tierSetLabel: { fontSize: 12, color: colors.textTertiary },
  tierSetChip: { height: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: radius.sm, backgroundColor: colors.surface },
  tierSetChipText: { fontSize: 12, fontWeight: '600', color: colors.textSecondary },
  tierTypesLinkRow: { paddingVertical: 12 },
  tierTypesLink: { fontSize: 13, fontWeight: '600', color: colors.textSecondary },
  doorHint: { fontSize: 12, color: colors.textSecondary, paddingVertical: 8 },

  // ── Chips (country / city / category) ──
  chipBlock: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 10,
  },
  chipLabel: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  chipScroll: {
    gap: 8,
    paddingVertical: 2,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  venueDetailsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 24,
  },
  venueDetailsGroup: { gap: 8 },
  venueDetailsGroupLabel: { fontSize: 12, color: colors.textTertiary },
  payoutRegimeNote: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary,
    marginTop: 8,
  },
  // Advisory, not an error: it warns about an FX conversion, it never blocks.
  payoutMismatchNote: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.warning ?? '#F5A524',
    marginTop: 8,
  },
  chip: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: radius.chip,
    backgroundColor: colors.surfaceRaised,
  },
  chipActive: {
    // Teal = the selected-state marker (semantic, POSH §1).
    backgroundColor: colors.primary,
  },
  chipText: {
    fontSize: 14,
    fontWeight: '500',
    color: colors.text,
  },
  chipTextActive: {
    color: colors.onPrimary,
  },
  occasionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  occasionDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.primary,
  },
  occasionMore: {
    justifyContent: 'center',
    paddingHorizontal: 6,
  },

  // ── Poster-theme swatches ──
  themeSwatch: {
    width: 56,
    height: 40,
    borderRadius: RADIUS.md,
    overflow: 'hidden',
    borderWidth: 2,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  themeSwatchSelected: {
    // Teal ring = the selected-state marker (semantic, matches chipActive).
    borderColor: colors.primary,
  },
  themeSwatchCheck: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0,0,0,0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ── Commune search dropdown (Haiti) ──
  communeList: {
    marginTop: 4,
    marginBottom: 4,
    borderRadius: RADIUS.md,
    backgroundColor: colors.surfaceRaised,
    overflow: 'hidden',
  },
  communeItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  communeItemText: {
    fontSize: 15,
    color: colors.text,
  },

  // ── Schedule inline error ──
  scheduleError: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 10,
  },
  scheduleErrorText: {
    flex: 1,
    fontSize: 13,
    color: colors.error,
    fontWeight: '500',
  },

  // ── Info row (RSVP) ──
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  infoText: {
    flex: 1,
    fontSize: 13,
    color: colors.textSecondary,
  },
  comingSoonNotice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginTop: 10,
    borderRadius: RADIUS.md,
    // Brightness step, no outline (tokens: borders are dividers, not boxes).
    backgroundColor: colors.surface,
  },
  comingSoonNoticeText: {
    flex: 1,
    fontSize: 13,
    color: colors.textSecondary,
  },
  // Inline US/CA paid-payout guidance at the top of the tickets section.
  stripeNotice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 12,
    marginTop: 10,
    borderRadius: RADIUS.md,
    // Brightness step, no outline (tokens: borders are dividers, not boxes).
    backgroundColor: colors.surface,
  },
  stripeNoticeBody: {
    flex: 1,
    gap: 6,
  },
  stripeNoticeText: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.textSecondary,
  },
  stripeNoticeCta: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.primary,
  },
  // Save-blocked validation banner (top of canvas).
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 12,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: RADIUS.md,
    // Tinted fill alone carries the state — no outline around the banner.
    backgroundColor: colors.error + '15',
  },
  errorBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    color: colors.error,
  },

  // ── Tickets ──
  currencyRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 14,
    marginBottom: 4,
  },
  currencyButton: {
    flex: 1,
    minHeight: 44,
    borderRadius: RADIUS.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  currencyButtonActive: {
    backgroundColor: colors.primary,
  },
  currencyText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  currencyTextActive: {
    color: colors.onPrimary,
  },
  tierCard: {
    backgroundColor: colors.surface,
    borderRadius: RADIUS.lg,
    paddingHorizontal: 14,
    paddingBottom: 4,
    marginTop: 14,
  },
  tierHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: 12,
  },
  tierTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  tierTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  // ── Per-tier options disclosure ──
  tierOptionsToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  tierOptionsToggleText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  tierOptionsSummary: {
    flex: 1,
    fontSize: 13,
    color: colors.textTertiary,
    textAlign: 'right',
  },
  // Inset one brightness step up from the tier card (surface → surfaceRaised).
  tierOptionsPanel: {
    backgroundColor: colors.surfaceRaised,
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  tierOptionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  flexOne: {
    flex: 1,
  },
  // The panel is already surfaceRaised, so its stepper buttons step back down
  // to `surface` — still a fill, never the page colour.
  stepperBtnOnRaised: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  stepperInput: {
    minWidth: 40,
    paddingVertical: 4,
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
  tierDuplicateRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 15,
  },
  tierDuplicateText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  onlineLabel: {
    fontSize: 17,
    color: colors.text,
  },
  tierSplit: {
    flexDirection: 'row',
    gap: 16,
  },
  tierSplitCell: {
    flex: 1,
  },
  // Quiet filled secondary (44pt tertiary-action height): a fill, not a
  // hairline ring (house rule, docs/POSH_DESIGN_BRIEF.md "Surfaces").
  addTierRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 44,
    marginTop: 12,
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
  },
  addTierText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  // Row for the per-tier Free / Unlimited switches.
  tierToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tierToggleLabel: {
    fontSize: 15,
    color: colors.text,
  },
  // Static replacement shown when Free (price) or Unlimited (qty) hides an input.
  tierStaticRow: {
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tierStaticText: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.text,
  },

  // ── Advanced settings disclosure ──
  advancedToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 18,
    marginTop: 12,
  },
  advancedToggleText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  settingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  settingTextCol: {
    flex: 1,
    gap: 4,
  },
  settingLabel: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.text,
  },
  settingHint: {
    fontSize: 13,
    color: colors.textSecondary,
    lineHeight: 18,
  },

  // ── Repeats (recurring events) ──
  repeatBlock: {
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: 10,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 6,
  },
  stepperLabel: {
    fontSize: 15,
    color: colors.text,
  },
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
  },
  stepperBtn: {
    width: 36,
    height: 36,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceRaised,
  },
  stepperValue: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
    minWidth: 28,
    textAlign: 'center',
  },

  // ── Footer ──
  // Footer sits on the canvas itself — the old colors.surface band + boxed Back
  // button read as a "weird background" strip (beta feedback).
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingTop: 10,
    gap: 10,
    // No hairline seam above the sticky bar: the canvas colour already
    // separates it from the scrolling form (fill, not a hairline).
    backgroundColor: colors.background,
    // The SafeAreaView already clears the home indicator; extra iOS padding
    // on top of it floated the bar (TestFlight: "too high and big").
    paddingBottom: Platform.OS === 'ios' ? 4 : 12,
  },
  // Filled secondary, 46pt to pair with the compact white primary. A dark-grey
  // fill, never a hairline outline; the white CTA still wins on contrast.
  backButton: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 46,
    paddingHorizontal: 22,
    borderRadius: radius.button,
    backgroundColor: colors.surfaceRaised,
  },
  backButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: colors.text,
  },
  footerCta: {
    flex: 1,
  },

  // ── iOS picker modal (ported from Step3) ──
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'flex-end',
  },
  modalSafeArea: {},
  modalContent: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.text,
  },
  modalButton: {
    fontSize: 17,
    color: colors.textSecondary,
  },
  modalButtonDone: {
    color: colors.primary,
    fontWeight: '600',
  },
  // CRITICAL: fixed height for picker — without this, picker has 0 height.
  pickerContainer: {
    height: 240,
    backgroundColor: colors.surface,
    paddingBottom: Platform.OS === 'ios' ? 20 : 0,
    // Centre the wheel. The iOS spinner lays out at its intrinsic width, so
    // without these it sits hard against the left edge of the sheet with dead
    // space to its right ("can it be centered").
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerSpinner: {
    width: '100%',
    alignSelf: 'center',
  },

  // ── Confirm sheet ──
  sheetBackdrop: {
    flex: 1,
    backgroundColor: colors.overlay,
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: RADIUS.xl,
    borderTopRightRadius: RADIUS.xl,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: colors.border,
    marginBottom: 20,
  },
  sheetTitle: {
    fontFamily: font.serif,
    fontSize: 30,
    lineHeight: 34,
    color: colors.text,
  },
  sheetBody: {
    fontSize: 14,
    color: colors.textSecondary,
    marginTop: 8,
    marginBottom: 24,
    lineHeight: 20,
  },
  sheetPublish: {
    width: '100%',
  },
  sheetDraft: {
    alignItems: 'center',
    paddingVertical: 16,
    marginTop: 4,
  },
  sheetDraftText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textSecondary,
    textDecorationLine: 'underline',
  },
});
