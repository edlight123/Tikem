import { Ionicons } from '@expo/vector-icons';
import { tierSalesEnded } from '../lib/tierSalesEnd';
import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  Modal,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import { useAndroidBottomInset } from '../hooks/useAndroidBottomInset';
import { X, Minus, Plus, Tag, ChevronDown, ChevronUp } from 'lucide-react-native';
import { collection, query, where, orderBy, getDocs } from 'firebase/firestore';
import { db } from '../config/firebase';
import { useI18n } from '../contexts/I18nContext';
import { normalizePromoValidationResponse } from '../lib/promoCodes';
import { useTheme } from '../contexts/ThemeContext';
import { formatCurrency } from '../lib/currency';
import { computeSelectionTotal, FREE_ORDER_CEILING, isFreeTier, MAX_FREE_TICKETS_PER_PERSON, tierMaxPerOrder } from '../lib/ticketPricing';
import { MAX_DOOR_TICKETS_PER_PERSON, doorPriceLabel, doorPriceOf, isDoorTier } from '../lib/payAtDoor';
import { priceOrder } from '../lib/buyerPricing';
import WhitePillCTA from './WhitePillCTA';
import MoneyText from './MoneyText';
import { colors as T, radius } from '../theme/tokens';
import { formatEventDateTime } from '../lib/eventClock';
import {
  addOnAvailability,
  addOnOrderLimit,
  addOnRemaining,
  addOnSubtotal,
  eventAddOns,
  type AddOnSelection,
  type EventAddOn,
} from '../lib/addOns';

interface TicketTier {
  id: string;
  name: string;
  description: string | null;
  price: number;
  /** Pay at the door: owed on arrival (price is then 0). */
  door_price?: number | null;
  total_quantity: number;
  sold_quantity: number;
  sales_start: string | null;
  sales_end: string | null;
  unlimited?: boolean;
  /** Organizer switched this tier off. The server refuses it, so it is never offered. */
  is_active?: boolean;
}

// Group discounts used to be fetched and applied here, but neither checkout route
// (create-payment-intent, moncash-button/initiate) applies them and the web
// checkout never shows them, so a buyer saw a lower total than they were charged.
// They stay out of the buyer's total until the server prices them.

interface PromoCodeValidation {
  valid: boolean;
  discount_percentage?: number;
  discount_amount?: number;
  error?: string;
}

/** Extra context about the chosen tier, so the caller can route and label the order. */
export interface PurchaseSelectionMeta {
  /** Display name of the chosen tier (e.g. "Free RSVP"). */
  tierName: string;
  /**
   * True when the order costs nothing. The caller MUST issue such an order
   * through the free-claim path rather than any payment gateway.
   */
  isFree: boolean;
  /**
   * Order total BEFORE any discount, in major units. Kept so the caller can show
   * the real price if a promo-zeroed order has to fall back to checkout.
   */
  grossPrice: number;
  /**
   * The order only reaches 0 because of the promo code — the tiers themselves
   * cost money. A hint for routing/labelling only: the server re-validates the
   * promo and has the final say on whether anything is issued for free.
   */
  promoZeroed: boolean;
  /** Every ticket type in the cart, in display order. One entry for a single-tier order. */
  lines: { tierId: string; quantity: number }[];
  /** Tickets the per-ticket service fee applies to (free tiers excluded). */
  paidQuantity: number;
  /** Add-ons picked after the tickets (lib/addOns). Their face is inside finalPrice. */
  addOns: AddOnSelection[];
}

interface TieredTicketSelectorProps {
  eventId: string;
  /** Most free tickets one claim may take (family events allow more): freeClaimCapFor(event). */
  freeClaimCap?: number;
  visible: boolean;
  onClose: () => void;
  onPurchase: (
    tierId: string,
    finalPrice: number,
    quantity: number,
    promoCode?: string,
    meta?: PurchaseSelectionMeta
  ) => void;
  currency?: string;
  /** Event country — decides whether the service fee is added to the total. */
  country?: string | null;
  /** The organizer's own absorb/pass-on choice, when they made one. */
  feeIncidence?: string | null;
  /**
   * The buyer already holds this event's free claim (a live free ticket). Free
   * tiers are shown but closed, with the reason; paid tiers still sell. The
   * server refuses a second free claim regardless; this keeps the picker honest.
   */
  freeClaimHeld?: boolean;
  /** Free tickets one person may claim here: 2, or the family size (lib/family). */
  freeCap?: number;
  /** The event's stored `add_ons` and their sold rollup `add_ons_sold`. */
  addOns?: unknown;
  addOnsSold?: Record<string, unknown> | null;
  /** The event's start and end: add-ons with no sales end stop selling when it ends. */
  eventStart?: unknown;
  eventEnd?: unknown;
}

interface TierQuantity {
  [tierId: string]: number;
}

/**
 * Below this remaining count the availability line is worth the pixels ("3
 * available"); above it the tier is effectively plentiful and the line is
 * dropped so a list of 5+ tiers stays scannable. Matches the 10-per-order cap
 * in `updateTierQuantity` — once stock is under the cap it constrains the buyer.
 */
const LOW_STOCK_THRESHOLD = 10;

/** Visible stepper buttons are 28pt; this slop lifts the touch target to 44pt. */
const STEPPER_HIT_SLOP = { top: 8, bottom: 8, left: 8, right: 8 };


export default function TieredTicketSelector({
  eventId,
  visible,
  onClose,
  onPurchase,
  currency,
  country,
  feeIncidence,
  freeClaimHeld = false,
  freeCap = MAX_FREE_TICKETS_PER_PERSON,
  addOns: rawAddOns,
  addOnsSold = null,
  eventStart = null,
  eventEnd = null,
}: TieredTicketSelectorProps) {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  // Clear of Android's system bar (edge to edge).
  const bottomInset = useAndroidBottomInset(0, 0);
  const { t, language } = useI18n();
  const locale = language === 'fr' ? 'fr-FR' : language === 'ht' ? 'fr-HT' : 'en-US';
  const displayCurrency = String(currency || 'HTG').toUpperCase();
  const [tiers, setTiers] = useState<TicketTier[]>([]);
  /** True when the tier fetch itself failed, as opposed to an event that
   *  genuinely has no tiers. The two look identical without it. */
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  
  // Store quantity per tier
  const [tierQuantities, setTierQuantities] = useState<TierQuantity>({});
  const [promoCode, setPromoCode] = useState('');
  const [promoValidation, setPromoValidation] = useState<PromoCodeValidation | null>(null);
  const [validatingPromo, setValidatingPromo] = useState(false);
  // Promo entry is collapsed behind a quiet toggle — it's optional, so it
  // shouldn't cost a permanent labelled section. Any validation result (applied
  // OR failed) forces it open so an applied code can never hide behind a tap.
  const [promoOpen, setPromoOpen] = useState(false);
  const promoExpanded = promoOpen || !!promoValidation;
  // Shown above the CTA when the cart can't go through as selected.
  const [cartNotice, setCartNotice] = useState<string | null>(null);
  // Add-ons: quantity per `${id}|${option}`, and the option shown per add-on.
  const [addOnQty, setAddOnQty] = useState<Record<string, number>>({});
  const [addOnOption, setAddOnOption] = useState<Record<string, string>>({});
  const allAddOns: EventAddOn[] = eventAddOns({ add_ons: rawAddOns });

  useEffect(() => {
    if (visible) {
      fetchTiers();
    }
  }, [visible, eventId]);

  const fetchTiers = async () => {
    try {
      setLoading(true);
      setLoadError(false);
      console.log('[TieredTicketSelector] Fetching tiers for event:', eventId);
      
      const tiersQuery = query(
        collection(db, 'ticket_tiers'),
        where('event_id', '==', eventId),
        orderBy('sort_order', 'asc')
      );
      
      const tiersSnapshot = await getDocs(tiersQuery);
      // `id` goes LAST: quantities are keyed by tier id, so a stray `id` field
      // in a tier document (an import, a copied tier) must never override the
      // document id. Two tiers sharing an id would share one counter, and "+"
      // on one row would light up the other.
      const tiersData = (tiersSnapshot.docs.map(doc => ({
        ...doc.data(),
        id: doc.id,
      })) as TicketTier[])
        // A tier the organizer deactivated is refused by both checkout routes
        // ("This ticket tier is not available."), so it is not offered at all.
        .filter(tier => tier.is_active !== false);
      
      console.log('[TieredTicketSelector] Fetched tiers:', tiersData.length);
      setTiers(tiersData);
    } catch (error) {
      console.error('[TieredTicketSelector] Error fetching tiers:', error);
      // Record the failure rather than swallowing it. This used to just
      // setTiers([]) with the note "so modal still shows", which turned any
      // fetch error — a missing composite index, a rules change, a dropped
      // connection — into a sheet with a "CHOOSE TICKETS" heading and nothing
      // under it. A buyer sees no tickets and no reason, and the failure is
      // invisible in a TestFlight screenshot.
      setTiers([]);
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  };

  const validatePromoCode = async () => {
    if (!promoCode.trim()) {
      setPromoValidation(null);
      return;
    }

    setValidatingPromo(true);
    try {
      const apiUrl = (
        process.env.EXPO_PUBLIC_API_URL ||
        process.env.EXPO_PUBLIC_WEB_URL ||
        'https://www.tikem.co'
      ).replace(/\/$/, '');
      const response = await fetch(
        `${apiUrl}/api/promo-codes?eventId=${eventId}&code=${encodeURIComponent(promoCode)}`
      );
      const data = await response.json();
      const normalized = normalizePromoValidationResponse(data);
      if (!normalized.valid) {
        // The server's wording is English and developer-facing; keep it in the log
        // and show the buyer a translated message instead.
        console.warn('[TieredTicketSelector] promo code rejected:', normalized.error);
        setPromoValidation({ valid: false, error: promoErrorMessage(normalized.error) });
      } else {
        setPromoValidation(normalized);
      }
    } catch (error) {
      console.error('Error validating promo code:', error);
      setPromoValidation({ valid: false, error: t('ticketSelector.promoErrors.failed') });
    } finally {
      setValidatingPromo(false);
    }
  };

  /** Map the validation endpoint's English refusal to translated copy. */
  const promoErrorMessage = (raw?: string): string => {
    const text = String(raw || '').toLowerCase();
    if (text.includes('expired')) return t('ticketSelector.promoErrors.expired');
    if (text.includes('maximum uses')) return t('ticketSelector.promoErrors.maxUses');
    if (text.includes('not yet valid')) return t('ticketSelector.promoErrors.notYetValid');
    if (text.includes('inactive')) return t('ticketSelector.promoErrors.inactive');
    if (text.includes('invalid') || text.includes('not found')) return t('ticketSelector.promoErrors.invalid');
    return t('ticketSelector.promoErrors.failed');
  };

  const isTierAvailable = (tier: TicketTier): boolean => {
    const now = new Date();

    if (tier.is_active === false) return false;
    
    // Check sales period
    if (tier.sales_start && new Date(tier.sales_start) > now) {
      return false;
    }
    // No end of its own: on sale until the event ends (lib/tierSalesEnd).
    if (tierSalesEnded(tier, { start: eventStart as any, end: eventEnd as any }, now)) {
      return false;
    }
    
    // Check availability
    const available = tier.total_quantity - tier.sold_quantity;
    return available > 0;
  };

  // Format an ISO sale-start for the "On sale {date}" label (short month + day).
  const formatOnSaleDate = (iso: string | null): string => {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    // Day AND time: "Nov 17, 12:00 AM". A date alone left buyers guessing
    // whether "Nov 17" meant now (SANTA PIANO, 2026-11-17).
    // A Haiti event reads "17 nov. 12:00 AM" in every language (lib/eventClock).
    return formatEventDateTime(
      d,
      { country },
      locale,
      { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' },
      { month: 'short', day: 'numeric' },
    );
  };

  /** The earliest upcoming sale start among active tiers, when NOTHING can be bought yet. */
  const nextSaleStart = (() => {
    if (!tiers.length || tiers.some((tt) => isTierAvailable(tt))) return null;
    const now = Date.now();
    const starts = tiers
      .filter((tt) => tt.is_active !== false && tt.sales_start && new Date(tt.sales_start).getTime() > now)
      .map((tt) => new Date(tt.sales_start as string).getTime())
      .sort((a, b) => a - b);
    return starts.length ? new Date(starts[0]).toISOString() : null;
  })();

  const getAvailableQuantity = (tier: TicketTier): number => {
    return tier.total_quantity - tier.sold_quantity;
  };

  const getTotalQuantity = (): number => {
    return Object.values(tierQuantities).reduce((sum, qty) => sum + qty, 0);
  };

  /**
   * Order total in MAJOR units. Summing and discounting happens on integer cents
   * inside `computeSelectionTotal` so repeated adds and a percentage discount
   * can't accumulate binary-float error (the old version summed floats and only
   * rounded at the very end).
   */
  const getTotalPrice = (): number => {
    const selections = tiers
      .map(tier => ({ price: tier.price, quantity: tierQuantities[tier.id] || 0 }))
      .filter(s => s.quantity > 0);

    // Only a code the server has validated changes the price. The discount is
    // per ticket, matching how both checkout routes price a promo.
    const tickets = promoValidation?.valid
      ? computeSelectionTotal(selections, {
          percentage: promoValidation.discount_percentage,
          amount: promoValidation.discount_amount,
        })
      : computeSelectionTotal(selections);
    // Add-ons at their stored price (a promo never applies to them), on cents.
    return Math.round((tickets + addOnSubtotal(selectedAddOns())) * 100) / 100;
  };

  /** Tier ids in the cart: what a tier-restricted add-on needs. */
  const cartTierIds = (): string[] => tiers.filter((tr) => (tierQuantities[tr.id] || 0) > 0).map((tr) => tr.id);

  /** Add-ons a buyer can see for this cart: on sale, or sold out (shown closed). */
  const visibleAddOns = (): Array<{ addOn: EventAddOn; soldOut: boolean }> => {
    const ids = cartTierIds();
    return allAddOns
      .map((addOn) => ({ addOn, state: addOnAvailability(addOn, { cartTierIds: ids, soldMap: addOnsSold, eventStart, eventEnd }) }))
      .filter((x) => x.state === 'available' || x.state === 'sold_out')
      .map((x) => ({ addOn: x.addOn, soldOut: x.state === 'sold_out' }));
  };

  /** The picked add-ons still valid for the cart, as sent to checkout. */
  const selectedAddOns = (): AddOnSelection[] => {
    const offered = new Map(visibleAddOns().filter((x) => !x.soldOut).map((x) => [x.addOn.id, x.addOn]));
    const out: AddOnSelection[] = [];
    for (const [key, qty] of Object.entries(addOnQty)) {
      if (!(qty > 0)) continue;
      const [id, option] = key.split('|');
      const addOn = offered.get(id);
      if (!addOn) continue;
      if ((addOn.options || []).length > 0 && !(addOn.options || []).includes(option)) continue;
      out.push({ id, option: option || null, quantity: qty, name: addOn.name, unitPrice: addOn.price });
    }
    return out;
  };

  const addOnTotalFor = (id: string) =>
    Object.entries(addOnQty).reduce((sum, [key, q]) => (key.split('|')[0] === id ? sum + (q || 0) : sum), 0);

  const updateAddOnQuantity = (addOn: EventAddOn, delta: number) => {
    const options = addOn.options || [];
    const option = options.length > 0 ? addOnOption[addOn.id] || options[0] : '';
    const key = `${addOn.id}|${option}`;
    const current = addOnQty[key] || 0;
    const remaining = addOnRemaining(addOn, addOnsSold);
    const cap = Math.min(addOnOrderLimit(addOn), remaining ?? Infinity);
    const others = addOnTotalFor(addOn.id) - current;
    const next = Math.max(0, Math.min(current + delta, cap - others));
    setAddOnQty((prev) => ({ ...prev, [key]: next }));
  };

  const updateTierQuantity = (tierId: string, delta: number) => {
    const tier = tiers.find(t => t.id === tierId);
    if (!tier) return;
    
    const currentQty = tierQuantities[tierId] || 0;
    const available = getAvailableQuantity(tier);
    // Pay at the door (lib/payAtDoor) reserves up to 6. Free tickets are limited
    // PER TYPE (the organizer's "Max per person", else the default of 2 or the
    // family size), with a higher ceiling across all free types.
    const door = isDoorTier(tier as any);
    const freeElsewhere = !door && isFreeTier(tier)
      ? tiers.reduce((sum, other) => (other.id !== tierId && isFreeTier(other) && !isDoorTier(other as any) ? sum + (tierQuantities[other.id] || 0) : sum), 0)
      : 0;
    const cap = door
      ? Math.min(MAX_DOOR_TICKETS_PER_PERSON, tierMaxPerOrder(tier as any) ?? Infinity)
      : isFreeTier(tier)
        ? Math.min(tierMaxPerOrder(tier as any) ?? freeCap, Math.max(0, Math.max(FREE_ORDER_CEILING, freeCap) - freeElsewhere))
        : Math.min(10, tierMaxPerOrder(tier as any) ?? Infinity);
    const newQty = Math.max(0, Math.min(currentQty + delta, available, cap));

    // Buyers can mix several types: free with free (each held to its own limit
    // above) and paid with paid. Free, paid and pay-at-the-door spots stay apart:
    // they are separate orders, so picking one kind clears the others.
    const kindOf = (t: typeof tier) => (isDoorTier(t as any) ? 'door' : isFreeTier(t) ? 'free' : 'paid');
    const tierKind = kindOf(tier);
    setCartNotice(null);
    setTierQuantities(prev => {
      const next: TierQuantity = { ...prev };
      if (delta > 0) {
        for (const other of tiers) {
          if (other.id === tierId) continue;
          if (kindOf(other) !== tierKind) delete next[other.id];
        }
      }
      next[tierId] = newQty;
      return next;
    });
  };

  const handlePurchase = () => {
    const lines = tiers
      .filter(t => (tierQuantities[t.id] || 0) > 0)
      .map(t => ({ tier: t, quantity: tierQuantities[t.id] || 0 }));
    if (lines.length === 0) return;
    const first = lines[0].tier;

    const quantity = lines.reduce((sum, l) => sum + l.quantity, 0);
    const finalPrice = getTotalPrice();
    // Undiscounted total, on integer cents like every other amount here.
    const pickedAddOns = selectedAddOns();
    const grossPrice =
      Math.round(
        (computeSelectionTotal(lines.map(l => ({ price: l.tier.price, quantity: l.quantity }))) +
          addOnSubtotal(pickedAddOns)) *
          100
      ) / 100;
    // The fixed part of the service fee is per PAID ticket.
    const paidQuantity = lines.reduce((sum, l) => sum + (l.tier.price > 0 ? l.quantity : 0), 0);

    // Several FREE types go down the free-claim path together. A mixed cart that a
    // 100%-off code takes to zero can't: only the promo case is refused here.
    if (finalPrice <= 0 && lines.length > 1 && grossPrice > 0) {
      setCartNotice(t('ticketSelector.mixedFreeBody'));
      return;
    }
    setCartNotice(null);

    // Only a code that validated is sent on. A rejected or never-applied code
    // would otherwise travel to checkout, where the server might still discount
    // it (or redeem it) while the buyer was shown the full price.
    const appliedPromo = promoValidation?.valid ? promoCode.trim() || undefined : undefined;

    onPurchase(first.id, finalPrice, quantity, appliedPromo, {
      tierName: lines.map(l => (lines.length > 1 ? `${l.quantity}× ${l.tier.name}` : l.tier.name)).join(', '),
      lines: lines.map(l => ({ tierId: l.tier.id, quantity: l.quantity })),
      paidQuantity,
      // A 0 total (a free tier, or a 100%-off promo on a paid one) must not reach
      // a gateway — the caller uses this to pick the free-claim path.
      isFree: finalPrice <= 0,
      grossPrice,
      promoZeroed: finalPrice <= 0 && grossPrice > 0,
      addOns: pickedAddOns,
    });

    // Reset state
    setTierQuantities({});
    setAddOnQty({});
    setAddOnOption({});
    setPromoCode('');
    setPromoValidation(null);
    setPromoOpen(false);
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={[styles.container, bottomInset]}>
        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>{t('ticketSelector.title')}</Text>
          <TouchableOpacity
            onPress={onClose}
            style={styles.closeButton}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
          >
            <X size={24} color={colors.text} />
          </TouchableOpacity>
        </View>

        {loading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <ScrollView keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" style={styles.content} showsVerticalScrollIndicator={false}>
            {/* Tier Selection with Quantities */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Text style={styles.sectionLabel}>{t('ticketSelector.chooseTickets')}</Text>
              </View>

              {/* A failed fetch and an event with no tiers used to look
                  identical: an empty list. Say which it is, and give the buyer
                  the retry that turns a dead sheet into a second chance. */}
              {loadError && tiers.length === 0 && (
                <View style={styles.tierRow}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.tierName}>
                      {t('ticketSelector.loadFailed')}
                    </Text>
                    <Text style={styles.tierMeta}>
                      {t('ticketSelector.loadFailedHint')}
                    </Text>
                  </View>
                  <TouchableOpacity onPress={fetchTiers} accessibilityRole="button">
                    <Text style={[styles.tierName, { color: colors.primary }]}>
                      {t('ticketSelector.retry')}
                    </Text>
                  </TouchableOpacity>
                </View>
              )}

              {/* Loaded fine, but the organizer has not created any ticket
                  types: say so, instead of a heading over an empty sheet. */}
              {!loadError && tiers.length === 0 && (
                <View style={[styles.tierRow, styles.tierRowLast]} accessibilityRole="text">
                  <View style={{ flex: 1 }}>
                    <Text style={styles.tierName}>{t('ticketSelector.noTiers')}</Text>
                  </View>
                </View>
              )}

              {/* Nothing is on sale yet: say when, plainly, above the rows,
                  instead of a sheet of greyed-out tiers that reads as broken. */}
              {!loadError && nextSaleStart && (
                <View style={styles.saleSoon} accessibilityRole="text">
                  <Ionicons name="time-outline" size={20} color={colors.text} />
                  <View style={{ flex: 1 }}>
                    <Text style={styles.saleSoonTitle}>{t('ticketSelector.saleSoonTitle')}</Text>
                    <Text style={styles.saleSoonWhen}>{formatOnSaleDate(nextSaleStart)}</Text>
                  </View>
                </View>
              )}

              {tiers.map((tier, index) => {
                const available = getAvailableQuantity(tier);
                // A held free claim closes every free tier (one claim per event).
                // A held free ticket never closes a pay-at-the-door spot (counted apart).
                const freeClaimClosed = freeClaimHeld && isFreeTier(tier) && !isDoorTier(tier as any);
                const isAvailable = isTierAvailable(tier) && !freeClaimClosed;
                const quantity = tierQuantities[tier.id] || 0;
                // On-sale gate (mirrors the web): empty bound = open. When not on
                // sale the stepper is hidden (isAvailable is false) and a subdued
                // label explains why instead of the generic sold-out copy.
                const now = new Date();
                const notYetOnSale = !!tier.sales_start && new Date(tier.sales_start) > now;
                const salesEnded = tierSalesEnded(tier, { start: eventStart as any, end: eventEnd as any }, now);
                const isSoldOut = !freeClaimClosed && !notYetOnSale && !salesEnded && !tier.unlimited && !isAvailable;
                // One quiet note per row, same precedence as before, except a
                // plentiful tier (unlimited, or stock above the per-order cap)
                // says nothing at all instead of spending a line on it.
                const note = freeClaimClosed
                  ? t('ticketSelector.freeAlreadyClaimed')
                  : notYetOnSale
                  ? t('ticketSelector.onSaleFrom').replace('{date}', formatOnSaleDate(tier.sales_start))
                  : salesEnded
                    ? t('ticketSelector.salesEnded')
                    : tier.unlimited
                      ? null
                      : !isAvailable
                        ? t('ticketSelector.soldOut')
                        : available <= LOW_STOCK_THRESHOLD
                          ? `${available} ${t('ticketSelector.available')}`
                          : null;
                const atMax = quantity >= available || quantity >= 10;

                return (
                  <View
                    key={tier.id}
                    style={[
                      styles.tierRow,
                      index === tiers.length - 1 && styles.tierRowLast,
                      !isAvailable && styles.tierRowDisabled,
                    ]}
                  >
                    <View style={styles.tierMain}>
                      <View style={styles.tierTitleLine}>
                        <Text
                          style={[
                            styles.tierName,
                            !isAvailable && styles.tierNameDisabled,
                          ]}
                          numberOfLines={1}
                        >
                          {tier.name}
                        </Text>
                        {/* A zero-price tier reads as "Free", never "0.00 HTG" —
                            an amount implies a charge that will never happen. */}
                        <Text style={styles.tierPrice} numberOfLines={1}>
                          {isDoorTier(tier as any)
                            ? doorPriceLabel(doorPriceOf(tier as any), displayCurrency, language)
                            : isFreeTier(tier)
                            ? t('common.free')
                            : formatCurrency(tier.price, displayCurrency)}
                        </Text>
                      </View>

                      {(note || tier.description) && (
                        <View style={styles.tierMetaLine}>
                          {note && (
                            <Text
                              style={[
                                styles.tierMeta,
                                isSoldOut && styles.tierMetaSoldOut,
                              ]}
                              numberOfLines={1}
                            >
                              {note}
                            </Text>
                          )}
                          {!!note && !!tier.description && (
                            <Text style={styles.tierMetaDot}>·</Text>
                          )}
                          {!!tier.description && (
                            <Text style={styles.tierMetaDescription} numberOfLines={1}>
                              {tier.description}
                            </Text>
                          )}
                        </View>
                      )}
                    </View>

                    {/* Quantity Selector (width reserved even when hidden) */}
                    <View style={styles.stepper}>
                      {isAvailable && (
                        <>
                          <TouchableOpacity
                            onPress={() => updateTierQuantity(tier.id, -1)}
                            disabled={quantity === 0}
                            hitSlop={STEPPER_HIT_SLOP}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('a11y.decrease')}, ${tier.name}`}
                            accessibilityState={{ disabled: quantity === 0 }}
                            style={[
                              styles.stepperButton,
                              quantity === 0 && styles.stepperButtonDisabled,
                            ]}
                          >
                            <Minus size={16} color={quantity === 0 ? colors.textTertiary : colors.primary} />
                          </TouchableOpacity>

                          <Text style={styles.stepperCount}>{quantity}</Text>

                          <TouchableOpacity
                            onPress={() => updateTierQuantity(tier.id, 1)}
                            disabled={atMax}
                            hitSlop={STEPPER_HIT_SLOP}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('a11y.increase')}, ${tier.name}`}
                            accessibilityState={{ disabled: atMax }}
                            style={[
                              styles.stepperButton,
                              atMax && styles.stepperButtonDisabled,
                            ]}
                          >
                            <Plus size={16} color={atMax ? colors.textTertiary : colors.primary} />
                          </TouchableOpacity>
                        </>
                      )}
                    </View>
                  </View>
                );
              })}

              {/* Add-ons — after the tickets (lib/addOns). Prices are the stored
                  ones; the server re-prices and re-checks stock at checkout. */}
              {getTotalQuantity() > 0 && visibleAddOns().length > 0 && (
                <View style={styles.addOnBlock}>
                  <View style={styles.sectionHeader}>
                    <Text style={styles.sectionLabel}>{t('addOns.sectionTitle')}</Text>
                    <Text style={styles.addOnHint}>{t('addOns.sectionHint')}</Text>
                  </View>
                  {visibleAddOns().map(({ addOn, soldOut }, index, list) => {
                    const options = addOn.options || [];
                    const option = options.length > 0 ? addOnOption[addOn.id] || options[0] : '';
                    const qty = addOnQty[`${addOn.id}|${option}`] || 0;
                    const total = addOnTotalFor(addOn.id);
                    const remaining = addOnRemaining(addOn, addOnsSold);
                    const cap = Math.min(addOnOrderLimit(addOn), remaining ?? Infinity);
                    const atMax = total >= cap;
                    const picked = options
                      .map((o) => ({ o, q: addOnQty[`${addOn.id}|${o}`] || 0 }))
                      .filter((x) => x.q > 0)
                      .map((x) => `${x.o} × ${x.q}`)
                      .join(', ');
                    const note = soldOut
                      ? t('addOns.soldOut')
                      : remaining !== null && remaining <= LOW_STOCK_THRESHOLD
                        ? t('addOns.leftCount', { count: remaining })
                        : null;
                    return (
                      <View
                        key={addOn.id}
                        style={[styles.tierRow, index === list.length - 1 && styles.tierRowLast, soldOut && styles.tierRowDisabled]}
                      >
                        <View style={styles.tierMain}>
                          <View style={styles.tierTitleLine}>
                            <Text style={[styles.tierName, soldOut && styles.tierNameDisabled]} numberOfLines={1}>
                              {addOn.name}
                            </Text>
                            <Text style={styles.tierPrice} numberOfLines={1}>
                              {formatCurrency(addOn.price, displayCurrency)}
                            </Text>
                          </View>
                          {(note || addOn.description) && (
                            <View style={styles.tierMetaLine}>
                              {note && <Text style={[styles.tierMeta, soldOut && styles.tierMetaSoldOut]} numberOfLines={1}>{note}</Text>}
                              {!!note && !!addOn.description && <Text style={styles.tierMetaDot}>·</Text>}
                              {!!addOn.description && (
                                <Text style={styles.tierMetaDescription} numberOfLines={1}>{addOn.description}</Text>
                              )}
                            </View>
                          )}
                          {!soldOut && options.length > 0 && (
                            <View style={styles.optionChips} accessibilityLabel={t('addOns.optionLabel')}>
                              {options.map((o) => (
                                <TouchableOpacity
                                  key={o}
                                  onPress={() => setAddOnOption((prev) => ({ ...prev, [addOn.id]: o }))}
                                  style={[styles.optionChip, o === option && styles.optionChipOn]}
                                  accessibilityRole="radio"
                                  accessibilityState={{ selected: o === option }}
                                  hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}
                                >
                                  <Text style={[styles.optionChipText, o === option && styles.optionChipTextOn]}>{o}</Text>
                                </TouchableOpacity>
                              ))}
                            </View>
                          )}
                          {!!picked && <Text style={styles.tierMeta}>{picked}</Text>}
                        </View>
                        <View style={styles.stepper}>
                          {!soldOut && (
                            <>
                              <TouchableOpacity
                                onPress={() => updateAddOnQuantity(addOn, -1)}
                                disabled={qty === 0}
                                hitSlop={STEPPER_HIT_SLOP}
                                accessibilityRole="button"
                                accessibilityLabel={`${t('a11y.decrease')}, ${addOn.name}`}
                                style={[styles.stepperButton, qty === 0 && styles.stepperButtonDisabled]}
                              >
                                <Minus size={16} color={qty === 0 ? colors.textTertiary : colors.primary} />
                              </TouchableOpacity>
                              <Text style={styles.stepperCount} accessibilityLiveRegion="polite">{qty}</Text>
                              <TouchableOpacity
                                onPress={() => updateAddOnQuantity(addOn, 1)}
                                disabled={atMax}
                                hitSlop={STEPPER_HIT_SLOP}
                                accessibilityRole="button"
                                accessibilityLabel={`${t('a11y.increase')}, ${addOn.name}`}
                                style={[styles.stepperButton, atMax && styles.stepperButtonDisabled]}
                              >
                                <Plus size={16} color={atMax ? colors.textTertiary : colors.primary} />
                              </TouchableOpacity>
                            </>
                          )}
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}

              {/* Promo Code — collapsed behind a quiet toggle */}
              {getTotalQuantity() > 0 && (
                <View style={styles.promoBlock}>
                  <TouchableOpacity
                    style={styles.promoToggle}
                    onPress={() => setPromoOpen(prev => !prev)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: promoExpanded }}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                  >
                    <Tag size={14} color={colors.textSecondary} />
                    <Text style={styles.promoToggleText}>{t('ticketSelector.havePromoCode')}</Text>
                    {promoExpanded ? (
                      <ChevronUp size={14} color={colors.textTertiary} />
                    ) : (
                      <ChevronDown size={14} color={colors.textTertiary} />
                    )}
                  </TouchableOpacity>

                  {promoExpanded && (
                    <>
                      <View style={styles.promoRow}>
                        <TextInput
                          style={styles.promoInput}
                          placeholder={t('ticketSelector.promoPlaceholder')}
                          placeholderTextColor={colors.textTertiary}
                          selectionColor={colors.primary}
                          value={promoCode}
                          onChangeText={(text) => {
                            setPromoCode(text);
                            // An edited code is no longer the code that validated.
                            if (promoValidation) setPromoValidation(null);
                          }}
                          autoCapitalize="characters"
                          onSubmitEditing={validatePromoCode}
                        />
                        <TouchableOpacity
                          style={styles.promoApplyButton}
                          onPress={validatePromoCode}
                          disabled={!promoCode.trim() || validatingPromo}
                        >
                          {validatingPromo ? (
                            <ActivityIndicator size="small" color={colors.text} />
                          ) : (
                            <Text
                              style={[
                                styles.promoApplyButtonText,
                                (!promoCode.trim() || validatingPromo) && styles.promoApplyButtonTextDisabled,
                              ]}
                            >
                              {t('ticketSelector.apply')}
                            </Text>
                          )}
                        </TouchableOpacity>
                      </View>

                      {promoValidation && (
                        <Text
                          style={[
                            styles.promoResultText,
                            { color: promoValidation.valid ? colors.success : colors.error },
                          ]}
                        >
                          {promoValidation.valid
                            ? promoValidation.discount_percentage
                              ? `✓ ${promoValidation.discount_percentage}% ${t('ticketSelector.discountApplied')}`
                              : promoValidation.discount_amount
                                ? `✓ ${formatCurrency(promoValidation.discount_amount, displayCurrency)} ${t('ticketSelector.discountApplied')}`
                                : `✓ ${t('ticketSelector.discountApplied')}`
                            : `✗ ${promoValidation.error}`
                          }
                        </Text>
                      )}
                    </>
                  )}
                </View>
              )}
            </View>
          </ScrollView>
        )}

        {/* Footer with Purchase Button */}
        {getTotalQuantity() > 0 && !loading && (() => {
          const totalQuantity = getTotalQuantity();
          const totalPrice = getTotalPrice();
          // A zero total must never promise a payment step: no gateway can take
          // 0, and the caller routes this order down the free-claim path instead.
          const isFreeOrder = totalPrice <= 0;
          // What the card is actually charged. In a buyer-pays market the service
          // fee is added on top, so showing the face total here and a bigger number
          // on the payment sheet would be the drip pricing the all-in rule forbids.
          // The server recomputes this. The fixed part of the fee (US/CA/FR) is
          // per PAID ticket, so free tiers in the cart are not counted.
          const paidQuantity = tiers.reduce(
            (sum, tier) => sum + (tier.price > 0 ? tierQuantities[tier.id] || 0 : 0),
            0
          );
          const orderPricing = priceOrder(
            totalPrice,
            { country, currency: displayCurrency, fee_incidence: feeIncidence },
            { quantity: paidQuantity }
          );
          const showFeeLine = orderPricing.feeOnTop && orderPricing.buyerFee > 0;
          // Pay at the door: nothing is charged online; this is owed on arrival.
          const doorDue = tiers.reduce((sum, tier) => sum + doorPriceOf(tier) * (tierQuantities[tier.id] || 0), 0);
          return (
          <View style={styles.footer}>
            <View style={styles.totalContainer}>
              <View>
                <Text style={styles.totalLabel}>
                  {totalQuantity} {totalQuantity === 1 ? t('ticketSelector.ticketSingular') : t('ticketSelector.ticketPlural')}
                </Text>
                {(promoValidation?.valid) && (
                  <Text style={styles.discountLabel}>
                    {t('ticketSelector.promoApplied')}
                  </Text>
                )}
                {(() => {
                  const n = selectedAddOns().reduce((s, a) => s + a.quantity, 0);
                  return n > 0 ? (
                    <Text style={styles.discountLabel}>
                      {n === 1 ? t('addOns.itemsOne') : t('addOns.itemsOther', { count: n })}
                    </Text>
                  ) : null;
                })()}
              </View>
              <View style={styles.priceContainer}>
                {isFreeOrder && doorDue > 0 ? (
                  <Text style={styles.totalPrice}>{doorPriceLabel(doorDue, displayCurrency, language)}</Text>
                ) : isFreeOrder ? (
                  <Text style={styles.totalPrice}>{t('common.free')}</Text>
                ) : (
                  <MoneyText amount={orderPricing.total} currency={displayCurrency as any} style={styles.totalPrice} splitCode />
                )}
                {showFeeLine && (
                  <Text style={styles.feeLine}>
                    {t('ticketSelector.includesFee', {
                      amount: formatCurrency(orderPricing.buyerFee, displayCurrency),
                    })}
                  </Text>
                )}
              </View>
            </View>
            {cartNotice && <Text style={styles.cartNotice}>{cartNotice}</Text>}
            {/* No subLabel: the amount lives once, in the total above. */}
            <WhitePillCTA
              variant={isFreeOrder ? 'rsvp' : 'paid'}
              label={
                isFreeOrder && doorDue > 0
                  ? t(`freeTicket.reserveButton.${totalQuantity === 1 ? 'one' : 'other'}`).replace('{count}', String(totalQuantity))
                  : isFreeOrder
                  ? t(`freeTicket.claimButton.${totalQuantity === 1 ? 'one' : 'other'}`).replace(
                      '{count}',
                      String(totalQuantity)
                    )
                  : t('ticketSelector.continueToPayment')
              }
              onPress={handlePurchase}
            />
          </View>
          );
        })()}
      </View>
    </Modal>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  addOnBlock: { marginTop: 18 },
  addOnHint: { fontSize: 12, color: colors.textTertiary },
  // Size / option choice: the one 4px corner, the white "chosen" fill.
  optionChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 8 },
  optionChip: { minWidth: 40, height: 32, paddingHorizontal: 10, alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm, backgroundColor: colors.surface },
  optionChipOn: { backgroundColor: T.white },
  optionChipText: { fontSize: 13, color: colors.text },
  optionChipTextOn: { color: T.onWhite, fontWeight: '700' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: colors.text,
  },
  closeButton: {
    padding: 4,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: {
    flex: 1,
  },
  section: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 8,
  },
  // Eyebrow + inline hint on ONE line, replacing the old stacked
  // title (16/600 + 12pt marginBottom) and subtitle rows.
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: colors.textSecondary,
  },
  // Quiet row on the black canvas, separated by a hairline — no card, no fill.
  tierRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  // The promo block carries its own top hairline, so the last tier drops its
  // divider to avoid a double rule.
  tierRowLast: {
    borderBottomWidth: 0,
  },
  // Unavailable rows recede, but stay readable: opacity on a tertiary
  // colour read as broken (owner, 2026-11-17).
  tierRowDisabled: {
    opacity: 0.7,
  },
  saleSoon: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    marginBottom: 12,
    borderRadius: 4,
    backgroundColor: colors.surfaceRaised,
  },
  saleSoonTitle: { fontSize: 13, color: colors.textSecondary },
  saleSoonWhen: { fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 2 },
  tierMain: {
    flex: 1,
    minWidth: 0,
  },
  tierTitleLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
  },
  tierName: {
    // flex (not flexShrink) so the price is pushed to the trailing edge and
    // prices line up in a column down a list of 5+ tiers.
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  tierNameDisabled: {
    color: colors.textSecondary,
  },
  tierPrice: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
  },
  tierMetaLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  tierMeta: {
    fontSize: 11,
    color: colors.textSecondary,
  },
  tierMetaSoldOut: {
    color: colors.error,
  },
  tierMetaDot: {
    fontSize: 11,
    color: colors.textTertiary,
  },
  tierMetaDescription: {
    flexShrink: 1,
    fontSize: 11,
    color: colors.textTertiary,
  },
  // Filled 28pt glyph buttons (44pt touch target via STEPPER_HIT_SLOP). A
  // fill, not a ring around nothing (POSH_DESIGN_BRIEF "Surfaces").
  stepper: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    // 28 + 8 + 20 + 8 + 28 — reserved even on unavailable rows (where the
    // controls are omitted) so the price column stays aligned.
    minWidth: 92,
  },
  stepperButton: {
    width: 28,
    height: 28,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperButtonDisabled: {
    opacity: 0.4,
  },
  stepperCount: {
    fontSize: 15,
    fontWeight: '700',
    color: colors.text,
    marginHorizontal: 8,
    minWidth: 20,
    textAlign: 'center',
  },
  promoBlock: {
    marginTop: 4,
    paddingBottom: 4,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  promoToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 12,
  },
  promoToggleText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  promoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 4,
  },
  promoInput: {
    flex: 1,
    height: 44,
    fontSize: 15,
    color: colors.text,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.chip,
    paddingHorizontal: 12,
  },
  promoApplyButton: {
    height: 44,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promoApplyButtonText: {
    color: colors.primary,
    fontSize: 14,
    fontWeight: '700',
  },
  promoApplyButtonTextDisabled: {
    color: colors.textTertiary,
  },
  promoResultText: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  footer: {
    padding: 20,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
  },
  totalContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  totalLabel: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.text,
  },
  discountLabel: {
    fontSize: 12,
    color: colors.success,
    marginTop: 2,
  },
  priceContainer: {
    alignItems: 'flex-end',
  },
  totalPrice: {
    fontSize: 24,
    fontWeight: 'bold',
    color: colors.text,
  },
  // The fee that makes up the difference between the tier prices above and the
  // total — quiet, but present before the buyer commits.
  cartNotice: {
    fontSize: 13,
    lineHeight: 18,
    color: colors.error,
    marginBottom: 12,
  },
  feeLine: {
    marginTop: 2,
    fontSize: 11,
    color: colors.textSecondary,
    textAlign: 'right',
  },
});
