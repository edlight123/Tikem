import React, { useCallback, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, RefreshControl, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { BarChart2, WifiOff } from 'lucide-react-native';
import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import { useLocaleFormat } from '../../lib/format';
import { radius, spacing } from '../../theme/tokens';
import { Skeleton } from '../../components/Skeleton';
import { Text as UIText } from '../../components/ui/Text';
import EmptyState from '../../components/EmptyState';
import SectionHeader from '../../components/SectionHeader';
import StatTriplet from '../../components/StatTriplet';
import OrganizerScreenHeader from '../../components/organizer/OrganizerScreenHeader';
import DailySalesChart from '../../components/organizer/DailySalesChart';
import { useOverlayHeaderInset } from '../../components/OverlayHeader';
import { fetchEventAnalytics, type EventAnalyticsResponse } from '../../lib/api/eventOrders';
import { formatMoneyLines } from '../../lib/orderDisplay';
import { getCachedEvent, getEventById } from '../../lib/api/organizer';
import { displayCapacity, isFreeOnlyEvent } from '../../lib/ticketPricing';
import { getEventInsights, type EventInsights } from '../../lib/eventViews';
import ViewInsightsCard from '../../components/organizer/ViewInsightsCard';

type RouteParams = { EventAnalytics: { eventId: string; eventTitle?: string } };

/**
 * Per-event analytics — the mobile twin of the web's
 * organizer/events/[id]/analytics: the metric triplet, page views (per day,
 * sources, views → tickets), then sales over time, sales by tier, buyers by
 * city and the door's check-in rate.
 */
export default function EventAnalyticsScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const route = useRoute<RouteProp<RouteParams, 'EventAnalytics'>>();
  const navigation = useNavigation<any>();
  const { eventId, eventTitle } = route.params;
  const insets = useSafeAreaInsets();
  const { height: headerH, onHeight } = useOverlayHeaderInset();
  const { t } = useI18n();
  const { formatDate } = useLocaleFormat();

  const [data, setData] = useState<EventAnalyticsResponse | null>(null);
  // Free-only events have no revenue to show (the REVENUE cell is hidden).
  // Seeded from the event cache so a known free event never flashes the cell.
  const [freeOnly, setFreeOnly] = useState(() => {
    const cached = getCachedEvent(eventId);
    return cached ? isFreeOnlyEvent(cached as any) : false;
  });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // Page views (lib/eventViews.ts): loaded on the side, never blocks the screen.
  const [insights, setInsights] = useState<EventInsights | null>(null);

  const load = useCallback(async () => {
    // Page views load beside the sales figures: never block them, but a pull
    // to refresh waits for both, so the spinner stops when everything is new.
    const views = getEventInsights(eventId)
      .then((v) => {
        if (v) setInsights(v);
      })
      .catch(() => {});
    try {
      const [analytics, eventDoc] = await Promise.all([
        fetchEventAnalytics(eventId),
        getEventById(eventId).catch(() => null),
      ]);
      setData(analytics);
      if (eventDoc) setFreeOnly(isFreeOnlyEvent(eventDoc as any));
      setFailed(false);
    } catch (e) {
      console.warn('[EventAnalytics] load failed', e);
      setFailed(true);
    } finally {
      setLoading(false);
    }
    await views;
  }, [eventId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const title = eventTitle || data?.event.title || '';
  const header = (
    <OrganizerScreenHeader
      title={t('organizerEventAnalytics.headerTitle')}
      subtitle={title || undefined}
      onBack={() => navigation.goBack()}
      overlay
      onHeight={onHeight}
    />
  );

  const tripletLabels = {
    revenue: t('organizerEventAnalytics.stats.revenue'),
    sold: t('organizerEventAnalytics.stats.sold'),
    checkIn: t('organizerEventAnalytics.stats.checkIn'),
  };

  if (loading) {
    return (
      <View style={styles.container}>
        {header}
        <View style={{ paddingTop: headerH }}>
          <View style={styles.statsWrap}>
            <StatTriplet
              items={[
                ...(freeOnly ? [] : [{ label: tripletLabels.revenue, value: null }]),
                { label: tripletLabels.sold, value: null },
                { label: tripletLabels.checkIn, value: null },
              ]}
            />
          </View>
          <View style={styles.section}>
            <Skeleton width={150} height={20} radius={4} style={{ marginBottom: 14 }} />
            <View style={styles.card}>
              <View style={styles.chartSkeletonRow}>
                {[40, 64, 30, 88, 52, 110, 46, 72, 36, 58].map((h, i) => (
                  <Skeleton key={i} width={14} height={h} radius={4} />
                ))}
              </View>
            </View>
          </View>
          {[0, 1].map((i) => (
            <View key={i} style={styles.section}>
              <Skeleton width={130} height={20} radius={4} style={{ marginBottom: 14 }} />
              <Skeleton width="100%" height={120} radius={radius.lg} />
            </View>
          ))}
        </View>
      </View>
    );
  }

  if (failed && !data) {
    return (
      <View style={styles.container}>
        {header}
        <View style={{ paddingTop: headerH, flex: 1, justifyContent: 'center' }}>
          <EmptyState
            icon={WifiOff}
            title={t('organizerEventAnalytics.loadFailedTitle')}
            subtitle={t('organizerEventAnalytics.loadFailedBody')}
            actionLabel={t('organizerEventAnalytics.retry')}
            onAction={() => {
              setLoading(true);
              load();
            }}
          />
        </View>
      </View>
    );
  }

  const a = data!.analytics;
  const currency = data!.event.currency || 'HTG';
  const [primaryRevenue, ...otherRevenue] = a.revenue;
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  // The 1,000,000 "unlimited" sentinel is not a real cap ("0% of 1000000").
  const cap = displayCapacity(a.capacity);
  const capacityPct = cap > 0 ? Math.round((a.ticketsSold / cap) * 100) : null;
  // Belt and braces: a "free" event that somehow took money still shows it.
  const hideRevenue = freeOnly && !a.revenue.some((r) => r.amount > 0);
  const bestDay = a.salesByDay.reduce<{ date: string; count: number } | null>(
    (best, d) => (!best || d.count > best.count ? d : best),
    null
  );
  const maxCity = Math.max(1, ...a.cities.map((c) => c.buyers));
  const views = data!.views ?? null;

  return (
    <View style={styles.container}>
      {header}
      <ScrollView
        // The header floats over the list, so the pull-to-refresh spinner sat
        // under it and a pull looked like it did nothing. iOS: start the
        // content below the header with an inset, which also places the
        // spinner there. Android: offset the spinner. (Ported from Tikra.)
        contentContainerStyle={{ paddingTop: Platform.OS === 'ios' ? 0 : headerH, paddingBottom: insets.bottom + 32 }}
        contentInset={Platform.OS === 'ios' ? { top: headerH } : undefined}
        contentOffset={Platform.OS === 'ios' ? { x: 0, y: -headerH } : undefined}
        scrollIndicatorInsets={Platform.OS === 'ios' ? { top: headerH } : undefined}
        automaticallyAdjustContentInsets={false}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressViewOffset={headerH}
          />
        }
      >
        {/* Metric triplet (§2.3). Confident zeros; extra currencies are a
            caption under the figure, never added into it. */}
        <View style={styles.statsWrap}>
          <StatTriplet
            items={[
              ...(hideRevenue
                ? []
                : [
                    {
                      label: tripletLabels.revenue,
                      value: formatMoneyLines([primaryRevenue ?? { currency, amount: 0 }]),
                      caption: otherRevenue.length
                        ? otherRevenue.map((r) => `+ ${formatMoneyLines([r])}`).join('\n')
                        : undefined,
                    },
                  ]),
              {
                label: tripletLabels.sold,
                value: a.ticketsSold,
                // Printed tickets sold count here like any ticket; the caption says how many.
                caption:
                  [
                    capacityPct !== null ? t('organizerEventAnalytics.ofCapacity', { pct: capacityPct, cap }) : '',
                    a.printed && a.printed.sold > 0 ? t('printedBundle.printed', { n: a.printed.sold }) : '',
                  ]
                    .filter(Boolean)
                    .join('\n') || undefined,
              },
              {
                label: tripletLabels.checkIn,
                value: a.ticketsSold > 0 ? pct(a.checkInRate) : '0%',
                caption: t('organizerEventAnalytics.checkedInCaption', { n: a.checkedIn }),
              },
              // Page views (server lib/events/views.ts), when the server sends them.
              ...(views
                ? [
                    {
                      label: t('eventViews.views'),
                      value: views.total.toLocaleString(),
                      caption: views.today > 0 ? t('eventViews.today', { count: views.today }) : undefined,
                    },
                  ]
                : []),
            ]}
            columns={(hideRevenue ? 2 : 3) + (views ? 1 : 0) === 4 ? 2 : 3}
          />
        </View>

        {insights ? (
          <View style={styles.section}>
            <SectionHeader title={t('viewInsights.title')} subtitle={t('viewInsights.subtitle')} />
            <ViewInsightsCard insights={insights} />
          </View>
        ) : null}

        {a.ticketsSold === 0 ? (
          <View style={styles.panelWrap}>
            <EmptyState
              variant="panel"
              icon={BarChart2}
              title={t('organizerEventAnalytics.empty.title')}
            />
          </View>
        ) : (
          <>
            {/* Sales over time */}
            <View style={styles.section}>
              <SectionHeader
                title={t('organizerEventAnalytics.sections.salesOverTime')}
                subtitle={
                  a.salesByDay.length === 1
                    ? t('organizerEventAnalytics.daysWithSalesOne')
                    : t('organizerEventAnalytics.daysWithSales', { n: a.salesByDay.length })
                }
              />
              <View style={styles.card}>
                {bestDay ? (
                  <UIText variant="eyebrow" style={styles.cardEyebrow}>
                    {t('organizerEventAnalytics.bestDay', { n: bestDay.count })} · {formatDate(`${bestDay.date}T12:00:00`, 'MMM d')}
                  </UIText>
                ) : null}
                <DailySalesChart
                  points={a.salesByDay}
                  formatDay={(d) => formatDate(`${d}T12:00:00`, 'MMM d')}
                />
              </View>
            </View>

            {/* Sales by tier */}
            {a.tiers.length > 0 ? (
              <View style={styles.section}>
                <SectionHeader title={t('organizerEventAnalytics.sections.byTier')} />
                <View style={styles.card}>
                  {a.tiers.map((tier, i) => {
                    const share = a.ticketsSold > 0 ? tier.sold / a.ticketsSold : 0;
                    return (
                      <View key={`${tier.name}-${i}`} style={[styles.barRow, i === a.tiers.length - 1 && styles.barRowLast]}>
                        <View style={styles.barHead}>
                          <Text style={styles.barName} numberOfLines={1}>
                            {tier.name || t('organizerOrders.generalAdmission')}
                          </Text>
                          <Text style={styles.barValue}>
                            {tier.sold} <Text style={styles.barPct}>{pct(share)}</Text>
                          </Text>
                        </View>
                        <View style={styles.track}>
                          <View style={[styles.fill, { width: `${Math.max(share * 100, 2)}%` }]} />
                        </View>
                        {tier.printed ? (
                          <Text style={styles.barCaption}>
                            {t('printedBundle.online', { n: Math.max(0, tier.sold - tier.printed) })} +{' '}
                            {t('printedBundle.printed', { n: tier.printed })}
                          </Text>
                        ) : null}
                        {!hideRevenue && tier.revenue.length > 0 ? (
                          <Text style={styles.barCaption}>{formatMoneyLines(tier.revenue)}</Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ) : null}

            {/* Buyers by city */}
            <View style={styles.section}>
              <SectionHeader title={t('organizerEventAnalytics.sections.byCity')} />
              <View style={styles.card}>
                {a.cities.length === 0 ? (
                  <Text style={styles.cardNote}>{t('organizerEventAnalytics.citiesEmpty')}</Text>
                ) : (
                  a.cities.slice(0, 8).map((c, i, list) => (
                    <View key={c.city} style={[styles.barRow, i === list.length - 1 && styles.barRowLast]}>
                      <View style={styles.barHead}>
                        <Text style={styles.barName} numberOfLines={1}>
                          {c.city}
                        </Text>
                        <Text style={styles.barValue}>
                          {c.buyers === 1
                            ? t('organizerEventAnalytics.buyersCountOne')
                            : t('organizerEventAnalytics.buyersCount', { n: c.buyers })}
                        </Text>
                      </View>
                      <View style={styles.track}>
                        <View style={[styles.fill, styles.fillNeutral, { width: `${Math.max((c.buyers / maxCity) * 100, 2)}%` }]} />
                      </View>
                    </View>
                  ))
                )}
              </View>
            </View>

            {/* Check-in */}
            <View style={styles.section}>
              <SectionHeader title={t('organizerEventAnalytics.sections.checkIn')} />
              <View style={styles.card}>
                <View style={styles.checkInHead}>
                  <Text style={styles.checkInPct}>{pct(a.checkInRate)}</Text>
                  <Text style={styles.checkInBody}>
                    {t('organizerEventAnalytics.checkInBody', { n: a.checkedIn, total: a.ticketsSold })}
                  </Text>
                </View>
                <View style={[styles.track, styles.trackTall]}>
                  <View style={[styles.fill, styles.fillAccent, { width: `${Math.max(a.checkInRate * 100, a.checkedIn > 0 ? 2 : 0)}%` }]} />
                </View>
              </View>
            </View>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    panelWrap: { paddingHorizontal: 16, marginTop: 24 },
    statsWrap: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.sm,
    },
    section: {
      paddingHorizontal: spacing.lg,
      paddingTop: 28,
    },
    // A fill a brightness step above the canvas — no hairline box.
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.lg,
    },
    cardEyebrow: {
      marginBottom: 16,
    },
    cardNote: {
      fontSize: 13,
      lineHeight: 20,
      color: colors.textSecondary,
    },
    chartSkeletonRow: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
      height: 132,
    },
    barRow: {
      marginBottom: 16,
    },
    barRowLast: {
      marginBottom: 0,
    },
    barHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      justifyContent: 'space-between',
      gap: 12,
      marginBottom: 8,
    },
    barName: {
      flex: 1,
      fontSize: 15,
      fontWeight: '500',
      color: colors.text,
    },
    barValue: {
      fontSize: 15,
      fontWeight: '600',
      color: colors.text,
      fontVariant: ['tabular-nums'],
    },
    barPct: {
      fontWeight: '400',
      color: colors.textTertiary,
    },
    barCaption: {
      marginTop: 6,
      fontSize: 12,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    track: {
      height: 6,
      borderRadius: 3,
      backgroundColor: colors.surfaceRaised,
      overflow: 'hidden',
    },
    trackTall: {
      height: 8,
      borderRadius: 4,
    },
    // White bars: teal is kept for the one bar that means something (check-in).
    fill: {
      height: '100%',
      borderRadius: 3,
      backgroundColor: colors.text,
    },
    fillAccent: {
      backgroundColor: colors.primary,
    },
    // Cities are a ranking, not a status — kept neutral so teal stays scarce.
    fillNeutral: {
      backgroundColor: colors.textSecondary,
    },
    checkInHead: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: 12,
      marginBottom: 14,
    },
    checkInPct: {
      fontSize: 28,
      fontWeight: '700',
      letterSpacing: -0.5,
      color: colors.text,
      fontVariant: ['tabular-nums'],
    },
    checkInBody: {
      flex: 1,
      fontSize: 13,
      lineHeight: 18,
      color: colors.textSecondary,
    },
  });
