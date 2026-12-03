import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { Wallet } from 'lucide-react-native';

import { useTheme } from '../../contexts/ThemeContext';
import { useActiveOrg } from '../../lib/activeOrg';
import { useI18n } from '../../contexts/I18nContext';
import { safeFormatForLanguage } from '../../lib/dates';
import { formatCurrency } from '../../lib/currency';
import { totalsByCurrency } from '../../lib/eventEarnings';
import {
  getCachedEarningsHub,
  peekEarningsHub,
  refreshEarningsHub,
  type EarningsHubSnapshot,
  type EventMoney,
} from '../../lib/earningsHubCache';
import { font, radius } from '../../theme/tokens';
import { resolvePosterTheme } from '../../lib/posterGradient';
import { Skeleton } from '../../components/Skeleton';
import EmptyState from '../../components/EmptyState';
import SectionHeader from '../../components/SectionHeader';
import StatusChip from '../../components/StatusChip';
import WhitePillCTA from '../../components/WhitePillCTA';
import StatTriplet from '../../components/StatTriplet';
import OrganizerScreenHeader from '../../components/organizer/OrganizerScreenHeader';
import FormSheet from '../../components/organizer/FormSheet';
import StatementsCard from '../../components/organizer/StatementsCard';
import { useOverlayHeaderInset } from '../../components/OverlayHeader';

import { Touchable } from '../../components/ui/Touchable';
import { Text as UIText } from '../../components/ui/Text';
/**
 * Org-level Earnings: leads with what the organizer can withdraw RIGHT NOW,
 * per currency (never summed across currencies), with one Withdraw action.
 *
 * Withdrawals on mobile are paid per event (withdraw-moncash / withdraw-bank
 * reserve and debit one event's earnings row), so the balance here is the sum
 * of each event's withdrawable figure, computed exactly as the per-event screen
 * and the withdraw routes compute it (lib/eventEarnings.ts). Withdraw takes the
 * organizer straight into that existing per-event withdrawal sheet: directly
 * when one event holds the balance, through a short "withdraw from" list when
 * several do. The by-event list below is an optional breakdown.
 *
 * The data is computed off-screen (lib/earningsHubCache.ts): the hub opens on
 * the last snapshot, prefetched from the dashboard or persisted from a previous
 * session, and refreshes quietly in the background on every focus.
 */
export default function OrganizerEarningsHubScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const navigation = useNavigation<any>();
  const activeOrg = useActiveOrg();
  const { t, language } = useI18n();
  const { height: headerH, onHeight } = useOverlayHeaderInset();
  // The ACTING org's money (events + payouts are org-scoped server-side via
  // X-Tikem-Org), cached per org. Not the signed-in uid: a finance admin sees
  // the org they act for.
  const userId = activeOrg.orgId;
  // An admin the owner granted read-only finances: figures, no money-out actions.
  const readOnly = !activeOrg.isOwner;

  const [snap, setSnap] = useState<EarningsHubSnapshot | null>(() =>
    userId ? peekEarningsHub(userId) : null
  );
  // True once a fetch has settled with no snapshot to show (so the empty/zero
  // states render instead of skeletons forever).
  const [settled, setSettled] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);

  // Hydrate from memory or AsyncStorage as soon as the user is known.
  useEffect(() => {
    if (!userId) return;
    let alive = true;
    getCachedEarningsHub(userId).then((cached) => {
      if (alive && cached) setSnap((cur) => (cur && cur.fetchedAt >= cached.fetchedAt ? cur : cached));
    });
    return () => {
      alive = false;
    };
  }, [userId]);

  const refresh = useCallback(async () => {
    if (!userId) return;
    try {
      const next = await refreshEarningsHub(userId);
      setSnap(next);
    } catch (e) {
      console.warn('Earnings hub refresh failed; showing cached data', e);
    } finally {
      setSettled(true);
    }
  }, [userId]);

  // Background refresh on every focus; the cached snapshot stays on screen meanwhile.
  useFocusEffect(
    useCallback(() => {
      refresh();
    }, [refresh])
  );

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  }, [refresh]);

  const events = snap?.events ?? [];
  const money: Record<string, EventMoney> = snap?.money ?? {};
  const payouts = snap?.payouts ?? null;
  const moneyFailed = snap?.moneyFailed ?? false;
  const loaded = !!snap || settled;
  const moneyLoaded = loaded;

  const withBalance = useMemo(
    () =>
      events
        .filter((e) => (money[e.id]?.availableMinor || 0) > 0)
        .sort((a, b) => (money[b.id]?.availableMinor || 0) - (money[a.id]?.availableMinor || 0)),
    [events, money]
  );

  const totals = useMemo(
    () =>
      totalsByCurrency(
        withBalance.map((e) => ({ currency: money[e.id].currency, amountMinor: money[e.id].availableMinor }))
      ),
    [withBalance, money]
  );

  // A confident zero in the organizer's usual currency (POSH §2.3).
  const zeroCurrency = useMemo(() => {
    const first = Object.values(money)[0]?.currency;
    return first || 'HTG';
  }, [money]);

  // Lifetime figures in the lead currency: gross sales, net to you, already
  // withdrawn. Only rows in that currency are added, never a mix.
  const leadCurrency = totals[0]?.currency || zeroCurrency;
  const stats = useMemo(() => {
    let gross = 0;
    let net = 0;
    let withdrawn = 0;
    for (const m of Object.values(money)) {
      if (m.currency !== leadCurrency) continue;
      gross += m.grossMinor;
      net += m.netMinor || 0;
      withdrawn += m.withdrawnMinor;
    }
    return { gross, net, withdrawn };
  }, [money, leadCurrency]);

  const payoutTone = (status: string) => {
    const k = String(status).toLowerCase();
    if (k === 'completed') return { tone: 'success', key: 'completed' };
    if (k === 'processing' || k === 'pending') return { tone: 'pending', key: k };
    if (k === 'failed') return { tone: 'error', key: 'failed' };
    if (k === 'cancelled') return { tone: 'neutral', key: 'cancelled' };
    return { tone: 'neutral', key: null as string | null };
  };
  const payoutMethodIcon = (method?: string): keyof typeof Ionicons.glyphMap => {
    const k = String(method || '').toLowerCase();
    if (k.includes('mobile') || k.includes('moncash')) return 'phone-portrait-outline';
    if (k.includes('stripe')) return 'card-outline';
    return 'business-outline';
  };
  // Per-event status, only when the earnings row supports it: money ready now
  // (teal), or a balance still settling (amber). Fully paid-out events get none.
  const eventStatus = (m?: EventMoney) => {
    if (!m) return null;
    if (m.availableMinor > 0) {
      return { status: 'active', label: t('organizerEarnings.settlementLabels.ready') };
    }
    const remaining = (m.netMinor || 0) - m.withdrawnMinor;
    const s = String(m.settlementStatus || '').toLowerCase();
    if (remaining > 0 && (s === 'pending' || s === 'locked')) {
      return { status: 'pending', label: t(`organizerEarnings.settlementLabels.${s}`) };
    }
    return null;
  };
  const payoutMethodLabel = (method?: string) => {
    const k = String(method || '').toLowerCase();
    if (k.includes('mobile') || k.includes('moncash')) return 'MonCash';
    if (k.includes('bank')) return t('organizerPayoutSettings.payoutHistory.method.bank');
    if (k.includes('stripe')) return 'Stripe';
    return method || '';
  };

  const startWithdraw = (eventId: string) => {
    setPickerOpen(false);
    navigation.navigate('OrganizerEventEarnings', { eventId, autoWithdraw: true });
  };

  const onWithdraw = () => {
    if (withBalance.length === 1) startWithdraw(withBalance[0].id);
    else if (withBalance.length > 1) setPickerOpen(true);
  };

  const readyLine =
    // Nothing ready: no line at all (the big 0 already says it; the old
    // sentence explained holds — owner rule: no explanatory sentences).
    withBalance.length === 0
      ? ''
      : withBalance.length === 1
        ? t('organizerEarningsHub.readyFromOne')
        : t('organizerEarningsHub.readyFrom').replace('{n}', String(withBalance.length));

  const splitAmount = (minor: number, currency: string) => {
    // "210,000.00 HTG" -> big number + small code; "$1,240.00" stays whole.
    const text = formatCurrency(minor, currency, { fromCents: true, decimals: currency === 'HTG' ? 0 : 2 });
    const m = /^(.*) ([A-Z]{3})$/.exec(text);
    return m ? { big: m[1], code: m[2] } : { big: text, code: '' };
  };

  const fmtStat = (minor: number) =>
    formatCurrency(minor, leadCurrency, { fromCents: true, decimals: leadCurrency === 'HTG' ? 0 : 2 });

  const renderBalance = () => {
    if (!moneyLoaded) {
      return (
        <View style={styles.balanceBlock}>
          <Skeleton width="62%" height={48} radius={4} />
          <Skeleton width="44%" height={12} radius={4} style={{ marginTop: 12 }} />
        </View>
      );
    }
    const rows = totals.length ? totals : [{ currency: zeroCurrency, amountMinor: 0 }];
    const lead = splitAmount(rows[0].amountMinor, rows[0].currency);
    return (
      <View style={styles.balanceBlock}>
        <View style={styles.balanceRow}>
          <Text style={styles.balance} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.5}>
            {lead.big}
          </Text>
          {lead.code ? <Text style={styles.balanceCode}>{lead.code}</Text> : null}
        </View>
        {/* Other currencies stay separate lines, never added to the first. */}
        {rows.slice(1).map((row) => (
          <Text key={row.currency} style={styles.balanceSecondary}>
            {t('organizerEarningsHub.availableIn')
              .replace('{amount}', formatCurrency(row.amountMinor, row.currency, { fromCents: true }))
              .replace('{currency}', row.currency)}
          </Text>
        ))}
        {moneyFailed || readyLine ? (
          <Text style={styles.balanceMeta}>
            {moneyFailed ? t('organizerEarningsHub.balanceUnavailable') : readyLine}
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      <OrganizerScreenHeader
        title=""
        onBack={() => navigation.goBack()}
        overlay
        onHeight={onHeight}
      />
      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingTop: headerH + 8 }]}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.textSecondary} />
        }
      >
        <Text style={styles.screenTitle} accessibilityRole="header">
          {t('organizerEarningsHub.title').toLowerCase()}
        </Text>
        {!loaded ? (
          [0, 1, 2].map((i) => (
            <Skeleton key={i} width="100%" height={96} radius={radius.xl} style={{ marginBottom: 12 }} />
          ))
        ) : events.length === 0 ? (
          <EmptyState icon={Wallet} title={t('organizerEarningsHub.empty')} compact />
        ) : (
          <>
            <UIText variant="eyebrow" style={styles.eyebrow}>{t('organizerEarnings.availableToWithdraw')}</UIText>
            {renderBalance()}

            {readOnly ? (
              <View style={styles.readOnlyRow}>
                <View style={styles.readOnlyDot} />
                <Text style={styles.readOnlyText}>{t('orgTeam.finance.readOnlyHub')}</Text>
              </View>
            ) : (
              <>
                {/* The one white primary action on this screen (POSH §2.2). */}
                {/* Only when there is something to take out: a greyed-out
                    Withdraw at 0 was a dead control. */}
                {moneyLoaded && withBalance.length > 0 ? (
                  <WhitePillCTA label={t('organizerEarningsHub.withdraw')} onPress={onWithdraw} />
                ) : null}

                <TouchableOpacity
                  style={styles.settingsLink}
                  onPress={() => navigation.navigate('OrganizerPayoutSettings')}
                  accessibilityRole="button"
                >
                  <Text style={styles.settingsLinkText}>{t('organizerEarningsHub.payoutSettings')}</Text>
                </TouchableOpacity>
              </>
            )}

            {moneyLoaded && !moneyFailed ? (
              <View style={styles.statsWrap}>
                <StatTriplet
                  items={[
                    { label: t('organizerEarningsHub.statGross'), value: fmtStat(stats.gross) },
                    { label: t('organizerEarningsHub.statNet'), value: fmtStat(stats.net) },
                    { label: t('organizerEarningsHub.statWithdrawn'), value: fmtStat(stats.withdrawn) },
                  ]}
                />
              </View>
            ) : null}

            {/* Monthly statements (PDF / CSV), as on the website's Finance page. */}
            <StatementsCard />

            <View style={styles.byEventHeader}>
              <SectionHeader title={t('organizerEarningsHub.byEventTitle')} />
            </View>

            {events.map((event) => {
              const posterUri = event.banner_image_url || event.cover_image_url;
              const when = event.start_datetime
                ? safeFormatForLanguage(event.start_datetime, 'MMM d, yyyy', language)
                : '';
              const m = money[event.id];
              const net =
                m && m.netMinor != null ? formatCurrency(m.netMinor, m.currency, { fromCents: true }) : null;
              const chip = eventStatus(m);

              return (
                <Touchable
                  key={event.id}
                  scale={0.98}
                  style={styles.row}
                  onPress={() => navigation.navigate('OrganizerEventEarnings', { eventId: event.id })}
                >
                  {/* Standalone 4:5 poster; the placeholder fill lives only inside its box. */}
                  <View style={styles.poster}>
                    {posterUri ? (
                      <Image
                        source={{ uri: posterUri }}
                        style={StyleSheet.absoluteFill}
                        contentFit="cover"
                        cachePolicy="memory-disk"
                        transition={150}
                        recyclingKey={event.id}
                      />
                    ) : (
                      // No artwork: the same poster gradient My Events shows, so
                      // the row never falls back to an empty grey box.
                      <LinearGradient
                        colors={resolvePosterTheme(event, event.id || event.title).colors}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={StyleSheet.absoluteFill}
                      />
                    )}
                  </View>
                  <View style={styles.rowBody}>
                    <Text style={styles.rowTitle} numberOfLines={2}>
                      {event.title}
                    </Text>
                    {!!when && (
                      <Text style={styles.rowMeta} numberOfLines={1}>
                        {when}
                      </Text>
                    )}
                  </View>
                  {net || chip ? (
                    <View style={styles.rowRight}>
                      {net ? (
                        <Text style={styles.rowNet} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                          {net}
                        </Text>
                      ) : null}
                      {m && m.heldByStripeMinor > 0 ? (
                        <Text style={styles.rowMeta} numberOfLines={1}>
                          + {formatCurrency(m.heldByStripeMinor, m.currency, { fromCents: true })} Stripe
                        </Text>
                      ) : null}
                      {chip ? (
                        <View style={styles.rowChip}>
                          <StatusChip status={chip.status} label={chip.label} />
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </Touchable>
              );
            })}

            {payouts && payouts.length > 0 ? (
              <>
                <View style={styles.byEventHeader}>
                  <SectionHeader title={t('organizerEarningsHub.recentPayouts')} />
                </View>
                {payouts.map((p) => {
                  const tone = payoutTone(p.status);
                  return (
                    <View key={p.id} style={styles.payoutRow}>
                      <View style={styles.payoutIcon}>
                        <Ionicons name={payoutMethodIcon(p.method)} size={22} color={colors.text} />
                      </View>
                      <View style={styles.rowBody}>
                        {!!payoutMethodLabel(p.method) && (
                          <Text style={styles.rowTitle} numberOfLines={1}>
                            {payoutMethodLabel(p.method)}
                          </Text>
                        )}
                        <Text style={styles.rowMeta} numberOfLines={1}>
                          {safeFormatForLanguage(p.createdAt, 'MMM d, yyyy', language)}
                        </Text>
                      </View>
                      <View style={styles.rowRight}>
                        <Text style={styles.rowNet} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
                          {formatCurrency(p.amount, p.currency || 'HTG', { fromCents: true })}
                        </Text>
                        <View style={styles.rowChip}>
                          <StatusChip
                            status={tone.tone}
                            label={tone.key ? t(`organizerPayoutSettings.payoutHistory.status.${tone.key}`) : p.status}
                          />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </>
            ) : null}
          </>
        )}
      </ScrollView>

      {/* Several events hold money: pick which balance to send. Only events with
          something to withdraw are listed, largest first. */}
      <FormSheet
        visible={pickerOpen && !readOnly}
        title={t('organizerEarningsHub.pickTitle')}
        onClose={() => setPickerOpen(false)}
        closeLabel={t('common.close')}
      >
        {withBalance.map((event) => {
          const m = money[event.id];
          return (
            <Touchable
              key={event.id}
              scale={0.98}
              style={styles.pickRow}
              onPress={() => startWithdraw(event.id)}
              accessibilityRole="button"
            >
              <Text style={styles.pickTitle} numberOfLines={1}>
                {event.title}
              </Text>
              <Text style={styles.pickAmount} numberOfLines={1}>
                {formatCurrency(m.availableMinor, m.currency, { fromCents: true })}
              </Text>
              <Ionicons name="chevron-forward" size={16} color={colors.textTertiary} />
            </Touchable>
          );
        })}
      </FormSheet>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    scrollContent: {
      paddingHorizontal: 20,
      paddingBottom: 48,
    },
    // Lowercase serif screen title, the same voice as My Events.
    screenTitle: {
      fontFamily: font.serif,
      fontSize: 30,
      lineHeight: 36,
      color: colors.text,
      marginBottom: 24,
    },
    eyebrow: {
      marginBottom: 8,
    },
    balanceBlock: {
      marginBottom: 28,
    },
    balanceRow: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 10,
    },
    balance: {
      flexShrink: 1,
      fontSize: 54,
      lineHeight: 62,
      fontWeight: '700',
      letterSpacing: -1.2,
      fontVariant: ['tabular-nums'],
      color: colors.text,
    },
    balanceCode: {
      fontSize: 22,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    balanceSecondary: {
      marginTop: 4,
      fontSize: 15,
      fontVariant: ['tabular-nums'],
      color: colors.textSecondary,
    },
    balanceMeta: {
      marginTop: 8,
      fontSize: 15,
      lineHeight: 21,
      color: colors.textSecondary,
    },
    // Read-only finance admin: status as dot + label (no pill, no button).
    readOnlyRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: 10,
      marginTop: 4,
      marginBottom: 8,
    },
    readOnlyDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      marginTop: 6,
      backgroundColor: colors.textSecondary,
    },
    readOnlyText: {
      flex: 1,
      fontSize: 15,
      lineHeight: 20,
      color: colors.textSecondary,
    },
    settingsLink: {
      alignSelf: 'center',
      paddingVertical: 16,
      paddingHorizontal: 8,
    },
    settingsLinkText: {
      fontSize: 15,
      color: colors.textSecondary,
      textDecorationLine: 'underline',
    },
    statsWrap: {
      marginTop: 12,
    },
    byEventHeader: {
      marginTop: 36,
    },
    // By-event rows: no card behind them. Poster left, title + date, money right;
    // rows are separated by space alone (no hairlines, no fills).
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      paddingVertical: 8,
      marginBottom: 8,
    },
    poster: {
      width: 60,
      aspectRatio: 4 / 5,
      borderRadius: radius.poster,
      overflow: 'hidden',
      // Loading placeholder only: it sits inside the poster's own 4:5 box.
      backgroundColor: colors.surfaceMuted,
    },
    rowBody: {
      flex: 1,
      minWidth: 0,
    },
    // Event titles in the serif, as everywhere else (owner: "keep the serif").
    rowTitle: {
      fontFamily: font.serif,
      fontSize: 21,
      lineHeight: 25,
      color: colors.text,
    },
    rowMeta: {
      marginTop: 4,
      fontSize: 15,
      color: colors.textSecondary,
    },
    rowRight: {
      alignItems: 'flex-end',
      maxWidth: 140,
    },
    rowNet: {
      fontSize: 17,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
      color: colors.text,
    },
    rowChip: {
      marginTop: 6,
      alignItems: 'flex-end',
    },
    payoutRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      padding: 16,
      borderRadius: radius.xl,
      backgroundColor: colors.surface,
      marginBottom: 12,
    },
    payoutIcon: {
      width: 48,
      height: 48,
      borderRadius: radius.md,
      backgroundColor: colors.surfaceRaised,
      alignItems: 'center',
      justifyContent: 'center',
    },
    pickRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 14,
      paddingHorizontal: 14,
      borderRadius: radius.md,
      backgroundColor: colors.surfaceRaised,
      marginBottom: 8,
    },
    pickTitle: {
      flex: 1,
      fontSize: 15,
      fontWeight: '600',
      color: colors.text,
    },
    pickAmount: {
      fontSize: 15,
      fontWeight: '700',
      color: colors.text,
    },
  });
