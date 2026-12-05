import RegistrationQuestionsFields, { useRegistrationAnswers } from './RegistrationQuestionsFields';
import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  TouchableOpacity,
  ScrollView,
  Platform,
} from 'react-native';
import { useAndroidBottomInset } from '../hooks/useAndroidBottomInset';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import { useNavigation } from '@react-navigation/native';
import { X, CreditCard, Lock, Smartphone, AlertCircle, Check } from 'lucide-react-native';
import { useTheme } from '../contexts/ThemeContext';
import { auth } from '../config/firebase';
import { backendJson } from '../lib/api/backend';
import { useI18n } from '../contexts/I18nContext';
import WhitePillCTA from './WhitePillCTA';
import { formatCurrency } from '../lib/currency';
import MoneyText from './MoneyText';
import { priceOrder } from '../lib/buyerPricing';
import { radius } from '../theme/tokens';
import { classifyCheckoutError, friendlyCheckoutError } from '../lib/checkoutErrors';
import type { Attribution } from '../lib/attribution';
import { useAuth } from '../contexts/AuthContext';
import { TicketNameFields, ticketSlotsFor, useTicketNames } from './TicketNameFields';

// Expo Go can't load native modules like Stripe. Detect it reliably via
// expo-constants. (The old `Platform.constants.expoConfig` check was always
// undefined in standalone/TestFlight builds too, so the app wrongly believed
// EVERY build was Expo Go — hiding Stripe card checkout and showing a bogus
// "not available in Expo Go" warning to real users.)
const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

// Conditionally import Stripe only if not in Expo Go
let StripeProvider: any;
let useStripe: any;
let isPlatformPaySupported: ((params?: any) => Promise<boolean>) | null = null;

if (!isExpoGo) {
  try {
    const stripe = require('@stripe/stripe-react-native');
    StripeProvider = stripe.StripeProvider;
    useStripe = stripe.useStripe;
    isPlatformPaySupported = stripe.isPlatformPaySupported;
  } catch (error) {
    console.warn('Stripe SDK not available in Expo Go');
  }
}

const STRIPE_PUBLISHABLE_KEY = process.env.EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY!;

/**
 * Google Pay must be told whether it is talking to Stripe test or live mode, and
 * the publishable key is the one reliable source of that in a given bundle.
 */
const STRIPE_IS_TEST_MODE = String(STRIPE_PUBLISHABLE_KEY || '').startsWith('pk_test_');

/** The wallet's own brand name — never translated. */
const WALLET_NAME = Platform.OS === 'ios' ? 'Apple Pay' : 'Google Pay';

/**
 * Apple Pay merchant identifier.
 *
 * Must match three things or the wallet button silently never appears:
 * the `com.apple.developer.in-app-payments` entitlement (written by the Stripe
 * config plugin in app.json), the Merchant ID registered in the Apple Developer
 * portal, and the merchant ID registered under Apple Pay in the Stripe Dashboard.
 */
const APPLE_PAY_MERCHANT_ID = 'merchant.co.tikem';

/**
 * Apple Pay / Google Pay merchant country: the country of the MERCHANT OF RECORD,
 * never the buyer's. The server says which (`merchantCountry`): the organizer's
 * for a US or FR organizer's sale (on_behalf_of), otherwise the Tikèm platform
 * (CA, Haiti card sales included). This is the fallback for a server that does
 * not send it yet. (Ported from Tikra 91a45f0d.)
 */
const PLATFORM_MERCHANT_COUNTRY = 'CA';

/** The server's merchant country, when it is a usable two-letter code. */
export function walletMerchantCountry(fromServer: unknown): string {
  const code = String(fromServer || '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : PLATFORM_MERCHANT_COUNTRY;
}

/** Where 3DS web views hand control back to the app. Matches `scheme` in app.json. */
const STRIPE_RETURN_URL = 'tikem://stripe-redirect';

// Feature flag: Sogepay (Haiti card processing) is not live yet. While disabled, Haiti events
// show only MonCash/NatCash. Flip to true to re-enable the Sogepay card option.
const SOGEPAY_ENABLED = false;
// Haiti card (Stripe platform charge, Visa/Mastercard in USD): OFF until the
// owner enables it after a real test payment. EAS env + OTA to turn on; the
// server's HAITI_CARD_ENABLED must be on too or the charge is refused.
const HAITI_CARD_ENABLED = process.env.EXPO_PUBLIC_HAITI_CARD_ENABLED === 'true';

// Feature flag: launching MonCash-only — NatCash hidden for now. The handler
// and backend path stay intact; flip to true to bring the option back.
const NATCASH_ENABLED = false;

interface PaymentModalProps {
  visible: boolean;
  onClose: () => void;
  eventId: string;
  eventTitle: string;
  userId: string;
  quantity: number;
  totalAmount: number;
  currency: string;
  country?: string;
  /** The organizer's own absorb/pass-on choice, when they made one. */
  feeIncidence?: string | null;
  tierId?: string;
  /**
   * A cart that mixes ticket types (VIP + General Admission). Every rail takes
   * `tiers` and it wins over `tierId` + `quantity` server-side, so a mixed cart is
   * priced and issued line by line instead of as N of the first tier.
   */
  tiers?: { tierId: string; quantity: number }[];
  /** Tickets the per-ticket service fee applies to (free tiers are excluded). */
  feeQuantity?: number;
  /** Add-ons picked with the tickets (lib/addOns). Their face is inside totalAmount; the server re-prices. */
  addOns?: { id: string; option: string | null; quantity: number; name: string; unitPrice: number }[];
  promoCodeId?: string;
  /** Promoter ref (`?ref=` on the event link) — resolved and attributed server-side. */
  refCode?: string;
  /** Tracking-link / utm attribution from the deep link; re-resolved server-side. */
  attribution?: Attribution | null;
  /** The organizer refund policy as one line (mobile/lib/refundPolicyText.ts). */
  refundPolicyText?: string;
  /** The event's registration questions (events.registration_questions), answered before the PaymentSheet. */
  registrationQuestions?: unknown;
  /** The organizer's choice: a name on every ticket (default) or one per order. */
  namePerTicket?: boolean;
  onSuccess: (paymentMethod: string, transactionId: string) => void;
}

/** /api/moncash-button/quote — the same pricing initiate charges. */
type MonCashQuote = {
  amountHtg: number;
  amountOriginal: number;
  originalCurrency: string;
  baseRate: number | null;
  effectiveRate: number | null;
  spreadPercent: number | null;
  buyerFeeOriginal: number;
  rateSource: 'live' | 'snapshot_fallback' | null;
};

function PaymentForm({
  eventId,
  eventTitle,
  userId,
  quantity,
  totalAmount,
  currency,
  country,
  feeIncidence,
  tierId,
  tiers,
  feeQuantity,
  addOns,
  promoCodeId,
  refCode,
  attribution,
  refundPolicyText,
  registrationQuestions,
  namePerTicket = true,
  onSuccess,
  onClose,
}: Omit<PaymentModalProps, 'visible'>) {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  // Clear of Android's system bar (edge to edge).
  const bottomInset = useAndroidBottomInset(0, 0);
  const navigation = useNavigation<any>();
  const { t } = useI18n();
  // Only use Stripe hooks if available
  const stripeHooks = useStripe
    ? useStripe()
    : { initPaymentSheet: null, presentPaymentSheet: null, retrievePaymentIntent: null };
  const { initPaymentSheet, presentPaymentSheet, retrievePaymentIntent } = stripeHooks;

  // Sent with every checkout call. Only a real cart is sent, so single-tier
  // orders keep the exact body they always had.
  const orderLines = tiers && tiers.length > 1 ? { tiers } : {};
  const tiersKey = tiers && tiers.length > 1 ? JSON.stringify(tiers) : '';

  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const regAnswers = useRegistrationAnswers(registrationQuestions, quantity);
  // A name on every ticket of a multi-ticket order (components/TicketNameFields).
  const { userProfile } = useAuth();
  const ticketNames = useTicketNames(
    ticketSlotsFor(tiers && tiers.length > 1 ? tiers : null, quantity),
    String((userProfile as any)?.full_name || (userProfile as any)?.display_name || ''),
    namePerTicket
  );

  const countryCode = String(country || '').toUpperCase();
  const isHaitiEvent = countryCode === 'HT' || countryCode === 'HAITI';
  // `totalAmount` is the FACE total. In a buyer-pays market the card is charged
  // that plus the service fee, so the Total row has to show the charged figure —
  // this is the last screen before payment, and it must not be the first place a
  // bigger number appears. The server recomputes the real charge; this is display.
  const orderPricing = priceOrder(
    totalAmount,
    { country, currency, fee_incidence: feeIncidence },
    { quantity: feeQuantity ?? quantity }
  );
  const showFeeLine = orderPricing.feeOnTop && orderPricing.buyerFee > 0;
  // Add-ons (lib/addOns) ride with every rail: only id / option / quantity,
  // the server prices them from the stored event.
  const addOnsBody =
    addOns && addOns.length > 0 ? { addOns: addOns.map((a) => ({ id: a.id, option: a.option, quantity: a.quantity })) } : {};
  const addOnsKey = JSON.stringify(addOnsBody);
  // Default to MonCash if Stripe not available (Expo Go)
  const [paymentMethod, setPaymentMethod] = useState<'stripe' | 'moncash' | 'natcash' | 'sogepay'>(
    isHaitiEvent ? 'moncash' : 'stripe'
  );

  // MonCash settles in HTG. For a USD-priced event the server converts at
  // checkout, so the buyer is shown the HTG figure first — from the SAME pricing
  // the charge uses (/api/moncash-button/quote). If the quote fails we show
  // nothing extra rather than a number that might be wrong.
  const isMobileMoney = paymentMethod === 'moncash' || paymentMethod === 'natcash';
  const needsHtgQuote = isHaitiEvent && isMobileMoney && String(currency || '').toUpperCase() === 'USD';
  const [htgQuote, setHtgQuote] = useState<MonCashQuote | null>(null);
  useEffect(() => {
    if (!needsHtgQuote) {
      setHtgQuote(null);
      return;
    }
    let cancelled = false;
    setHtgQuote(null);
    backendJson<MonCashQuote>(`/api/moncash-button/quote`, {
      method: 'POST',
      body: JSON.stringify({ eventId, quantity, tierId, ...orderLines, ...addOnsBody, promoCodeId }),
    })
      .then((q) => {
        if (cancelled) return;
        const valid =
          Number.isFinite(Number(q?.amountHtg)) &&
          Number(q.amountHtg) > 0 &&
          Number.isFinite(Number(q?.baseRate)) &&
          String(q?.originalCurrency || '').toUpperCase() === 'USD';
        setHtgQuote(valid ? q : null);
      })
      .catch(() => {
        if (!cancelled) setHtgQuote(null);
      });
    return () => {
      cancelled = true;
    };
  }, [needsHtgQuote, eventId, quantity, tierId, tiersKey, addOnsKey, promoCodeId]);

  // Whether to name Apple Pay on the card row.
  //
  // The wallet lives inside Stripe's sheet, which only opens after "Pay" — so a
  // row reading "Visa, Mastercard, AmEx" tells a buyer with Apple Pay set up that
  // it is not on offer, and they close the screen. A tester did exactly that.
  // Asked of the SDK rather than assumed from Platform.OS, so the label is never
  // promising a button that will not be there.
  //
  // On Android the same question covers Google Pay, and it doubles as the gate
  // for passing `googlePay` to the sheet: a build whose manifest lacks the Wallet
  // API flag (app.json `enableGooglePay`) answers false here, so the sheet is
  // simply card-only rather than erroring.
  const [walletAvailable, setWalletAvailable] = useState(false);
  // Set once the server says this organizer cannot take card payments at all, so
  // the buyer is not invited to tap Pay into the same refusal again.
  const [cardUnavailable, setCardUnavailable] = useState(false);
  useEffect(() => {
    let cancelled = false;
    if (!isPlatformPaySupported || isHaitiEvent) return;
    isPlatformPaySupported(
      Platform.OS === 'android' ? { googlePay: { testEnv: STRIPE_IS_TEST_MODE } } : undefined
    )
      .then((supported) => {
        if (!cancelled) setWalletAvailable(Boolean(supported));
      })
      .catch(() => {
        // Unknown means silent: a missing mention is a smaller error than a
        // promise the sheet cannot keep.
      });
    return () => {
      cancelled = true;
    };
  }, [isHaitiEvent]);

  // Card on a Haiti event: an international Visa/Mastercard charged in USD as a
  // Tikèm platform charge (the server converts the HTG price at the day's rate).
  // Only offered where the Stripe SDK and key are present; MonCash never needs them.
  const cardAvailable =
    !isExpoGo &&
    Boolean(StripeProvider) &&
    Boolean(STRIPE_PUBLISHABLE_KEY) &&
    (!isHaitiEvent || HAITI_CARD_ENABLED);

  // Stripe Payment
  const handleStripePayment = async () => {
    if (!initPaymentSheet || !presentPaymentSheet) {
      setError(t('paymentModal.errors.stripeUnavailable'));
      return;
    }
    if (cardUnavailable) {
      setError(t('paymentModal.errors.organizerCardUnavailable'));
      return;
    }
    // Ticket names and registration answers before any money moves (shown under each field).
    const holderNames = ticketNames.validate();
    if (!holderNames) return;
    const registrationAnswers = regAnswers.questions.length > 0 ? regAnswers.validate() : null;
    if (regAnswers.questions.length > 0 && !registrationAnswers) return;
    setProcessing(true);
    setError(null);

    try {
      // Step 1: Create payment intent from your backend
      const data = await backendJson<{
        clientSecret: string;
        /** Merchant of record's country for Apple Pay / Google Pay. */
        merchantCountry?: string;
        pricing?: { currency?: string };
        // The seats the server is holding for this checkout (lib/tickets/seatHolds.ts).
        seatHold?: { id: string; expiresAt: string; releaseToken: string };
      }>(`/api/create-payment-intent`, {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          quantity,
          tierId,
          ...orderLines,
          // Only id / option / quantity: the server prices add-ons from the event.
          ...(addOns && addOns.length > 0
            ? { addOns: addOns.map((a) => ({ id: a.id, option: a.option, quantity: a.quantity })) }
            : {}),
          promoCodeId,
          ...(refCode ? { refCode } : {}),
          ...(attribution ? { attribution } : {}),
          ...(registrationAnswers ? { registrationAnswers } : {}),
          ...(holderNames.length > 0 ? { holderNames } : {}),
        }),
      });

      // Step 2: Hand the intent to Stripe's PaymentSheet. It owns the card form,
      // Apple Pay, Link and 3DS — which is why there is no card input on this
      // screen any more. iOS also offers "Scan card" inside the sheet, using the
      // camera permission declared in app.json.
      const merchantCountry = walletMerchantCountry(data.merchantCountry);
      const { error: initError } = await initPaymentSheet({
        merchantDisplayName: 'Tikèm',
        paymentIntentClientSecret: data.clientSecret,
        // The sheet hides the wallet button by itself on a device or account
        // where Apple Pay is unavailable, so this is safe to pass unconditionally.
        applePay: { merchantCountryCode: merchantCountry },
        // Google Pay only when the device + build said yes above. Unlike Apple
        // Pay, handing the sheet a Google Pay config on a build without the
        // Wallet API manifest flag is not guaranteed to degrade quietly.
        ...(Platform.OS === 'android' && walletAvailable
          ? {
              googlePay: {
                merchantCountryCode: merchantCountry,
                currencyCode: String(data.pricing?.currency || currency || 'USD').toUpperCase(),
                testEnv: STRIPE_IS_TEST_MODE,
              },
            }
          : {}),
        // A ticket is issued as soon as the charge clears, so a method that
        // settles days later (bank debits, Konbini) would hand out a ticket
        // before the money exists. Cards and wallets only.
        allowsDelayedPaymentMethods: false,
        returnURL: STRIPE_RETURN_URL,
        // The app has no light mode, so let the sheet match rather than follow
        // the phone and flash white over a black screen.
        style: 'alwaysDark',
        appearance: {
          colors: {
            primary: colors.primary,
            background: colors.background,
            componentBackground: colors.surface,
            componentBorder: colors.border,
            componentDivider: colors.border,
            primaryText: colors.text,
            secondaryText: colors.textSecondary,
            componentText: colors.text,
            placeholderText: colors.textTertiary,
            icon: colors.textSecondary,
            error: colors.error,
          },
          shapes: { borderRadius: radius.md },
        },
      });

      if (initError) {
        // Thrown as-is (not re-wrapped): the SDK error carries a customer-facing
        // `localizedMessage`, which the sanitizer below may use.
        throw initError;
      }

      // Step 3: Present it. Dismissing the sheet is a decision, not a failure —
      // it must leave no error text behind, or a buyer who changed their mind is
      // told something went wrong.
      const { error: sheetError } = await presentPaymentSheet();
      if (sheetError) {
        if (sheetError.code === 'Canceled') {
          // Give the held seats back now instead of when the hold expires.
          // Best-effort: a failure just means the hold runs out on its own.
          if (data.seatHold) {
            backendJson(`/api/checkout/release-hold`, {
              method: 'POST',
              body: JSON.stringify({ holdId: data.seatHold.id, releaseToken: data.seatHold.releaseToken }),
            }).catch(() => undefined);
          }
          setProcessing(false);
          return;
        }
        throw sheetError;
      }

      // Step 4: The sheet reports success without handing back the intent, and a
      // ticket depends on this, so read the real status from Stripe instead of
      // assuming it. The id is derivable from the client secret if that read fails.
      let paymentIntentId = data.clientSecret.split('_secret')[0];
      if (retrievePaymentIntent) {
        const { paymentIntent, error: retrieveError } = await retrievePaymentIntent(
          data.clientSecret
        );
        if (!retrieveError && paymentIntent) {
          paymentIntentId = paymentIntent.id;
          // 'Processing' is a pass: the webhook finishes those. Only an outright
          // failed or abandoned intent must not produce a ticket.
          if (
            paymentIntent.status === 'RequiresPaymentMethod' ||
            paymentIntent.status === 'Canceled'
          ) {
            throw new Error(t('paymentModal.errors.paymentFailed'));
          }
        }
      }

      // Success is announced by the caller (EventDetail.handlePaymentSuccess),
      // which shows the single success Alert and routes to Tickets. Firing our
      // own Alert here would double up, so we just hand off and close.
      // Confirm the order with the server, like the website does: if the event sold out while the
      // buyer was paying, the server refunds the payment and answers 409. Never celebrate that.
      // Any other failure is fine: the payment webhook finishes the order.
      if (paymentIntentId) {
        try {
          await backendJson('/api/tickets/create-from-payment', {
            method: 'POST',
            body: JSON.stringify({ paymentIntentId, clientSecret: data.clientSecret }),
          });
        } catch (confirmErr: any) {
          if (Number(confirmErr?.status || confirmErr?.payload?.status || 0) === 409) {
            const key = 'paymentModal.errors.soldOutRefunded';
            setError(
              t(key) === key
                ? 'These tickets sold out while you were paying. Your payment is being refunded in full.'
                : t(key)
            );
            return;
          }
        }
      }
      onSuccess('stripe', paymentIntentId);
      onClose();
    } catch (err: any) {
      // Never render err.message: from backendJson it ends in the request URL, and
      // older servers passed Stripe's developer text (with acct_ ids) through.
      if (classifyCheckoutError(err) === 'organizer_unavailable') {
        setCardUnavailable(true);
      }
      // Haiti card refusals: below the card minimum, or no trustworthy rate.
      const code = String(err?.payload?.code || '');
      const minimumHtg = Number(err?.payload?.minimumHtg);
      if (code === 'card_amount_below_minimum' && minimumHtg > 0) {
        setError(t('paymentModal.errors.cardBelowMinimum', { amount: minimumHtg.toLocaleString('en-US') }));
        return;
      }
      if (code === 'card_fx_unavailable') {
        setError(t('paymentModal.errors.cardFxUnavailable'));
        return;
      }
      if (String(err?.code || code) === 'registration_answers_invalid') {
        setError(t('registrationQuestions.serverInvalid'));
        return;
      }
      setError(friendlyCheckoutError(err, t, 'paymentModal.errors.paymentFailed'));
    } finally {
      setProcessing(false);
    }
  };

  // The ticket names and registration answers for the Haiti rails (MonCash,
  // NatCash, Sogepay), checked before the buyer leaves for the gateway and sent
  // with the order (the server validates and stages them, lib/checkout/orderExtras).
  // Null when something is missing: the fields show what to fix.
  const orderExtrasBody = (): Record<string, unknown> | null => {
    const holderNames = ticketNames.validate();
    if (!holderNames) return null;
    const registrationAnswers = regAnswers.questions.length > 0 ? regAnswers.validate() : null;
    if (regAnswers.questions.length > 0 && !registrationAnswers) return null;
    return {
      ...(holderNames.length > 0 ? { holderNames } : {}),
      ...(registrationAnswers ? { registrationAnswers } : {}),
    };
  };

  // Sogepay Payment (Haiti card processing)
  const handleSogepayPayment = async () => {
    const extras = orderExtrasBody();
    if (!extras) return;
    setProcessing(true);
    setError(null);

    try {
      const data = await backendJson<{ redirectUrl: string }>(`/api/sogepay/initiate`, {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          quantity,
          tierId,
          ...orderLines,
          ...addOnsBody,
          promoCode: promoCodeId,
          ...(refCode ? { refCode } : {}),
          ...(attribution ? { attribution } : {}),
          ...extras,
        }),
      });

      if (!data.redirectUrl) {
        throw new Error(t('paymentModal.errors.missingSogepayUrl'));
      }

      onClose();
      navigation.navigate('PaymentWebView', {
        url: data.redirectUrl,
        title: t('screens.payment.complete'),
        eventId,
      });
    } catch (err: any) {
      setError(friendlyCheckoutError(err, t, 'paymentModal.errors.sogepayFailed'));
      setProcessing(false);
    }
  };

  // MonCash Payment (Haiti Mobile Money) - MerchantApi
  const handleMonCashPayment = async () => {
    const extras = orderExtrasBody();
    if (!extras) return;
    setProcessing(true);
    setError(null);

    try {
      const data = await backendJson<{ redirectUrl: string }>(`/api/moncash-button/initiate`, {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          quantity,
          tierId,
          ...orderLines,
          ...addOnsBody,
          promoCode: promoCodeId,
          ...(refCode ? { refCode } : {}),
          ...(attribution ? { attribution } : {}),
          ...extras,
          mobileMoneyProvider: 'moncash',
          forceFormPost: true,
        }),
      });

      if (!data.redirectUrl) {
        throw new Error(t('paymentModal.errors.missingMoncashUrl'));
      }

      const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      onClose();
      navigation.navigate('PaymentWebView', {
        url: data.redirectUrl,
        title: t('screens.payment.complete'),
        authToken: token,
        eventId,
      });
    } catch (err: any) {
      setError(friendlyCheckoutError(err, t, 'paymentModal.errors.moncashFailed'));
      setProcessing(false);
    }
  };

  // NatCash Payment (same backend as MonCash MerchantApi)
  const handleNatCashPayment = async () => {
    const extras = orderExtrasBody();
    if (!extras) return;
    setProcessing(true);
    setError(null);

    try {
      const data = await backendJson<{ redirectUrl: string }>(`/api/moncash-button/initiate`, {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          quantity,
          tierId,
          ...orderLines,
          ...addOnsBody,
          promoCode: promoCodeId,
          ...(refCode ? { refCode } : {}),
          ...(attribution ? { attribution } : {}),
          ...extras,
          mobileMoneyProvider: 'natcash',
          forceFormPost: true,
        }),
      });

      if (!data.redirectUrl) {
        throw new Error(t('paymentModal.errors.missingMoncashUrl'));
      }

      const token = auth.currentUser ? await auth.currentUser.getIdToken() : null;
      onClose();
      navigation.navigate('PaymentWebView', {
        url: data.redirectUrl,
        title: t('screens.payment.complete'),
        authToken: token,
        eventId,
      });
    } catch (err: any) {
      setError(friendlyCheckoutError(err, t, 'paymentModal.errors.natcashFailed'));
      setProcessing(false);
    }
  };

  const handlePayment = () => {
    if (paymentMethod === 'stripe') {
      handleStripePayment();
    } else if (paymentMethod === 'sogepay') {
      handleSogepayPayment();
    } else if (paymentMethod === 'moncash') {
      handleMonCashPayment();
    } else if (paymentMethod === 'natcash') {
      handleNatCashPayment();
    }
  };

  return (
    <View style={[styles.container, bottomInset]}>
      {/* Header */}
      <View style={styles.header}>
        <View style={styles.headerContent}>
          <Text style={styles.headerTitle}>{t('screens.payment.complete')}</Text>
          <Text style={styles.headerSubtitle}>
            {quantity}x {eventTitle}
          </Text>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={styles.closeButton}
          hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <X size={24} color={colors.textSecondary} />
        </TouchableOpacity>
      </View>

      <ScrollView style={styles.scrollView} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        {/* The organizer's registration questions, before the PaymentSheet. */}
        <TicketNameFields state={ticketNames} editable={!processing} />
        <RegistrationQuestionsFields state={regAnswers} editable={!processing} maxHeight={10000} />

        {/* Payment Method Selection */}
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('paymentModal.selectMethod')}</Text>

          {/* Card (Stripe). On a Haiti event: Visa/Mastercard, charged in USD. */}
          {cardAvailable && (
            <TouchableOpacity
              style={[styles.methodRow, paymentMethod === 'stripe' && styles.methodRowActive]}
              onPress={() => setPaymentMethod('stripe')}
              accessibilityRole="radio"
              accessibilityState={{ selected: paymentMethod === 'stripe' }}
            >
              <View style={styles.methodIcon}>
                <CreditCard size={20} color={paymentMethod === 'stripe' ? colors.primary : colors.textTertiary} />
              </View>
              <View style={styles.methodContent}>
                <Text
                  style={[
                    styles.methodTitle,
                    paymentMethod === 'stripe' && styles.methodTitleActive,
                  ]}
                >
                  {t('paymentModal.methods.card')}
                </Text>
                {cardUnavailable ? (
                  <Text style={styles.methodSubtitle}>{t('paymentModal.methods.cardUnavailable')}</Text>
                ) : null}
              </View>
              <View style={styles.methodCheck}>
                {paymentMethod === 'stripe' && <Check size={18} color={colors.primary} />}
              </View>
            </TouchableOpacity>
          )}

          {/* Sogepay Card Payment (Haiti) — hidden until Sogepay goes live */}
          {isHaitiEvent && SOGEPAY_ENABLED && (
            <TouchableOpacity
              style={[styles.methodRow, paymentMethod === 'sogepay' && styles.methodRowActive]}
              onPress={() => setPaymentMethod('sogepay')}
              accessibilityRole="radio"
              accessibilityState={{ selected: paymentMethod === 'sogepay' }}
            >
              <View style={styles.methodIcon}>
                <CreditCard size={20} color={paymentMethod === 'sogepay' ? colors.primary : colors.textTertiary} />
              </View>
              <View style={styles.methodContent}>
                <Text
                  style={[
                    styles.methodTitle,
                    paymentMethod === 'sogepay' && styles.methodTitleActive,
                  ]}
                >
                  {t('paymentModal.methods.card')}
                </Text>
                <Text
                  style={[
                    styles.methodSubtitle,
                    paymentMethod === 'sogepay' && styles.methodSubtitleActive,
                  ]}
                >
                  {t('paymentModal.methods.sogepay')}
                </Text>
              </View>
              <View style={styles.methodCheck}>
                {paymentMethod === 'sogepay' && <Check size={18} color={colors.primary} />}
              </View>
            </TouchableOpacity>
          )}
          
          {/* Show message if in Expo Go */}
          {isExpoGo && (
            <View style={styles.expoGoWarning}>
              <AlertCircle size={18} color={colors.warning} />
              <Text style={styles.expoGoWarningText}>
                {t('paymentModal.expoGo.base')}
                {isHaitiEvent ? ` ${t('paymentModal.expoGo.haitiSuffix')}` : ''}
              </Text>
            </View>
          )}

          {/* MonCash (Haiti only) */}
          {isHaitiEvent && (
            <TouchableOpacity
              style={[styles.methodRow, paymentMethod === 'moncash' && styles.methodRowActive]}
              onPress={() => setPaymentMethod('moncash')}
              accessibilityRole="radio"
              accessibilityState={{ selected: paymentMethod === 'moncash' }}
            >
              <View style={styles.methodIcon}>
                <Smartphone size={20} color={paymentMethod === 'moncash' ? colors.primary : colors.textTertiary} />
              </View>
              <View style={styles.methodContent}>
                <Text
                  style={[
                    styles.methodTitle,
                    paymentMethod === 'moncash' && styles.methodTitleActive,
                  ]}
                >
                  {t('paymentModal.methods.moncash')}
                </Text>
              </View>
              <View style={styles.methodCheck}>
                {paymentMethod === 'moncash' && <Check size={18} color={colors.primary} />}
              </View>
            </TouchableOpacity>
          )}

          {/* NatCash (Haiti only) */}
          {isHaitiEvent && NATCASH_ENABLED && (
            <TouchableOpacity
              style={[styles.methodRow, paymentMethod === 'natcash' && styles.methodRowActive]}
              onPress={() => setPaymentMethod('natcash')}
              accessibilityRole="radio"
              accessibilityState={{ selected: paymentMethod === 'natcash' }}
            >
              <View style={styles.methodIcon}>
                <Smartphone size={20} color={paymentMethod === 'natcash' ? colors.primary : colors.textTertiary} />
              </View>
              <View style={styles.methodContent}>
                <Text
                  style={[
                    styles.methodTitle,
                    paymentMethod === 'natcash' && styles.methodTitleActive,
                  ]}
                >
                  {t('paymentModal.methods.natcash')}
                </Text>
              </View>
              <View style={styles.methodCheck}>
                {paymentMethod === 'natcash' && <Check size={18} color={colors.primary} />}
              </View>
            </TouchableOpacity>
          )}
        </View>

        {/* No card fields here on purpose: Stripe's PaymentSheet collects the
            card, offers Apple Pay and Link, and handles 3DS once "Pay" is
            tapped. The __DEV__ test-card hint went with it — the sheet shows
            saved and scanned cards of its own. */}

        {/* Error Message */}
        {error && (
          <View style={styles.errorContainer}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {/* Add-ons in the order, itemized above the total. */}
        {addOns && addOns.length > 0 && (
          <View style={styles.feeBreakdown}>
            <Text style={styles.feeRowLabel}>{t('addOns.sectionTitle')}</Text>
            {addOns.map((a) => (
              <View key={`${a.id}|${a.option || ''}`} style={styles.feeRow}>
                <Text style={styles.feeRowLabel} numberOfLines={1}>
                  {`${a.name}${a.option ? ` (${a.option})` : ''} × ${a.quantity}`}
                </Text>
                <Text style={styles.feeRowValue}>{formatCurrency(a.unitPrice * a.quantity, currency)}</Text>
              </View>
            ))}
          </View>
        )}

        {/* Total Amount — itemized when the buyer is carrying the service fee, so
            the number is explained rather than merely larger. */}
        {showFeeLine && (
          <View style={styles.feeBreakdown}>
            <View style={styles.feeRow}>
              <Text style={styles.feeRowLabel}>{t('paymentModal.subtotal')}</Text>
              <Text style={styles.feeRowValue}>
                {formatCurrency(orderPricing.faceValue, currency)}
              </Text>
            </View>
            <View style={styles.feeRow}>
              <Text style={styles.feeRowLabel}>
                {t('paymentModal.serviceFee')}
              </Text>
              <Text style={styles.feeRowValue}>
                {formatCurrency(orderPricing.buyerFee, currency)}
              </Text>
            </View>
            <Text style={styles.feeNonRefundable}>{t('paymentModal.serviceFeeNonRefundable')}</Text>
          </View>
        )}
        <View style={[styles.totalContainer, showFeeLine && styles.totalContainerAttached]}>
          <Text style={styles.totalLabel}>{t('paymentModal.totalAmount')}</Text>
          <MoneyText amount={orderPricing.total} currency={currency as any} style={styles.totalAmount} splitCode />
        </View>
        {/* Haiti card: the total above is the HTG price; the card is charged in USD. */}
        {isHaitiEvent && paymentMethod === 'stripe' && String(currency).toUpperCase() === 'HTG' && (
          <Text style={styles.infoText}>{t('paymentModal.cardChargedUsd')}</Text>
        )}
        {/* USD event paid over MonCash: what MonCash will actually take, in HTG,
            with the rate and Tikèm's spread disclosed. */}
        {needsHtgQuote && htgQuote && (
          <View style={styles.htgQuote}>
            <Text style={styles.htgQuoteAmount}>
              {t('paymentModal.moncashQuote.approx', {
                amount: formatCurrency(Number(htgQuote.amountHtg), 'HTG'),
              })}
            </Text>
            <Text style={styles.htgQuoteDetail}>
              {t('paymentModal.moncashQuote.rateDetail', {
                rate: Number(htgQuote.baseRate).toFixed(2),
                spread: Math.round(Number(htgQuote.spreadPercent || 0) * 100),
              })}
            </Text>
          </View>
        )}

        {/* The refund terms this order is bought under (snapshotted on the tickets). */}
        {refundPolicyText ? (
          <Text style={[styles.feeNonRefundable, { marginTop: 8 }]}>
            {refundPolicyText}
            {refundPolicyText !== t('refundPolicy.unset') ? ` ${t('refundPolicy.feeNote')}` : ''}
          </Text>
        ) : null}
        {/* Security Badge */}
        <View style={styles.securityBadge}>
          <Lock size={14} color={colors.textSecondary} />
          <Text style={styles.securityText}>{t('paymentModal.securedBy')}</Text>
        </View>
      </ScrollView>

      {/* Action Buttons */}
      <View style={styles.actions}>
        <TouchableOpacity
          style={styles.cancelButton}
          onPress={onClose}
          disabled={processing}
        >
          <Text style={styles.cancelButtonText}>{t('common.cancel')}</Text>
        </TouchableOpacity>

        {/* The amount lives in the Total row above — repeating it on the button
            read as unpolished to testers, so the CTA is just the verb. */}
        <WhitePillCTA
          variant="paid"
          style={styles.payButtonPill}
          label={t('paymentModal.pay')}
          loading={processing}
          disabled={processing || (paymentMethod === 'stripe' && cardUnavailable)}
          onPress={handlePayment}
        />
      </View>
    </View>
  );
}

export default function PaymentModal(props: PaymentModalProps) {
  const { t } = useI18n();
  const { colors } = useTheme();
  const styles = getStyles(colors);

  // Haiti events can pay by MonCash without Stripe, so they must render the plain
  // form when the Stripe SDK/key is absent — a missing publishable key must never
  // block Haitian checkout. With the key present they get the provider, for the
  // Visa/Mastercard option.
  const isHaitiEvent = ['HT', 'HAITI'].includes(String(props.country || '').toUpperCase());

  // In Expo Go, without the Stripe SDK, or (Haiti only) without a key: render
  // without StripeProvider.
  if (isExpoGo || !StripeProvider || (isHaitiEvent && !STRIPE_PUBLISHABLE_KEY)) {
    return (
      <Modal
        visible={props.visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={props.onClose}
      >
        <PaymentForm {...props} />
      </Modal>
    );
  }

  if (!STRIPE_PUBLISHABLE_KEY) {
    // The env var name is for us, not the buyer: it goes to the log only.
    console.warn('[PaymentModal] EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY is not set in this bundle');
    return (
      <Modal
        visible={props.visible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={props.onClose}
      >
        <View style={styles.container}>
          <View style={styles.errorContainer}>
            <AlertCircle size={48} color={colors.error} />
            <Text style={styles.errorText}>
              {t('paymentModal.stripeMissingKey')}
            </Text>
            <TouchableOpacity style={styles.payButton} onPress={props.onClose}>
              <Text style={styles.payButtonText}>{t('common.close')}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    );
  }

  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      <StripeProvider
        publishableKey={STRIPE_PUBLISHABLE_KEY}
        // Apple Pay renders ONLY when the provider knows the merchant id; without
        // it the sheet quietly falls back to card-only with no error anywhere.
        merchantIdentifier={APPLE_PAY_MERCHANT_ID}
        // Lets the SDK return from a 3DS web view without stranding the buyer.
        urlScheme="tikem"
      >
        <PaymentForm {...props} />
      </StripeProvider>
    </Modal>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 20,
    paddingBottom: 16,
  },
  headerContent: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 22,
    fontWeight: 'bold',
    color: colors.text,
    marginBottom: 4,
  },
  headerSubtitle: {
    fontSize: 15,
    color: colors.textSecondary,
  },
  closeButton: {
    padding: 4,
  },
  scrollView: {
    flex: 1,
    paddingHorizontal: 20,
  },
  section: {
    marginTop: 20,
  },
  // Quiet overline so the method rows themselves are the loudest thing here.
  sectionTitle: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    color: colors.textTertiary,
    marginBottom: 4,
  },
  // Payment methods read as plain rows on the black canvas — no tinted card, no
  // heavy border, no filled icon chip. Selection is carried by a teal check plus
  // full-strength label text, with unselected rows sitting back a step.
  methodRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    paddingHorizontal: 14,
    marginBottom: 8,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
  },
  methodRowActive: {
    backgroundColor: colors.surfaceRaised,
  },
  methodIcon: {
    width: 26,
    alignItems: 'center',
    marginRight: 14,
  },
  methodContent: {
    flex: 1,
  },
  methodTitle: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 1,
  },
  methodTitleActive: {
    color: colors.text,
  },
  methodSubtitle: {
    fontSize: 13,
    color: colors.textTertiary,
  },
  methodSubtitleActive: {
    color: colors.textSecondary,
  },
  methodCheck: {
    width: 20,
    alignItems: 'flex-end',
  },
  infoText: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.textSecondary,
    marginTop: 10,
  },
  errorContainer: {
    marginTop: 16,
    padding: 16,
    backgroundColor: colors.error + '15',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.error,
  },
  errorText: {
    fontSize: 13,
    color: colors.error,
    textAlign: 'center',
  },
  // Subtotal + fee rows, shown only when the buyer carries the fee. They sit
  // above the total and own the top rule, so the total row drops its own.
  feeBreakdown: {
    marginTop: 24,
    gap: 6,
  },
  feeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  feeRowLabel: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  feeRowValue: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  feeNonRefundable: {
    marginTop: 4,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textSecondary,
  },
  totalContainer: {
    marginTop: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  // When the breakdown is above, it already drew the rule — the total belongs to
  // the same block rather than starting a second one.
  totalContainerAttached: {
    marginTop: 10,
    paddingTop: 0,
    borderTopWidth: 0,
  },
  htgQuote: {
    marginTop: 8,
    alignItems: 'flex-end',
  },
  htgQuoteAmount: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  htgQuoteDetail: {
    marginTop: 2,
    fontSize: 12,
    lineHeight: 16,
    color: colors.textSecondary,
  },
  totalLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  totalAmount: {
    fontSize: 28,
    fontWeight: 'bold',
    color: colors.text,
  },
  securityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 16,
    marginBottom: 24,
  },
  securityText: {
    fontSize: 12,
    color: colors.textSecondary,
  },
  actions: {
    flexDirection: 'row',
    gap: 12,
    padding: 20,
  },
  cancelButton: {
    flex: 1,
    paddingVertical: 16,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  payButton: {
    flex: 2,
    paddingVertical: 16,
    borderRadius: radius.md,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  payButtonPill: {
    flex: 2,
  },
  payButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#FFFFFF',
  },
  expoGoWarning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    padding: 16,
    backgroundColor: 'rgba(245, 158, 11, 0.12)',
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.4)',
    marginBottom: 12,
  },
  expoGoWarningText: {
    flex: 1,
    fontSize: 13,
    color: '#FCD34D',
    lineHeight: 20,
  },
});
