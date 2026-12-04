import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import { useLocaleFormat } from '../../lib/format';
import { radius, spacing } from '../../theme/tokens';
import type { EventInsights } from '../../lib/eventViews';

/**
 * Page views for one event, the app twin of the web's ViewInsightsPanel:
 * the takeaway line, four figures, one bar per day for 30 days with today in
 * emerald, where visitors came from, and saves / new followers as pills.
 */
export default function ViewInsightsCard({ insights }: { insights: EventInsights }) {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t, language } = useI18n();
  const { formatDate } = useLocaleFormat();

  const nf = (n: number) => {
    try {
      return n.toLocaleString(language);
    } catch {
      return String(n);
    }
  };
  const day = (key: string, pattern: string) => formatDate(`${key}T12:00:00`, pattern);

  const tk = insights.takeaway;
  const takeaway =
    tk.key === 'source_day'
      ? t('viewInsights.takeaway.source_day', {
          source: t(`viewInsights.sourceInline.${tk.params.source}`),
          day: day(String(tk.params.day), 'EEEE'),
        })
      : tk.key === 'best_day'
        ? t('viewInsights.takeaway.best_day', { day: day(String(tk.params.day), 'EEEE, MMM d') })
        : t(`viewInsights.takeaway.${tk.key}`, { pct: tk.params.pct ?? '' });

  const max = Math.max(1, ...insights.series.map((p) => p.views));
  // Tap a bar to read that day (Stephanie, 2026-12-03: "when you click the
  // bars it should display the number of views for that day"). Today until then.
  const [picked, setPicked] = useState<string | null>(null);
  const shownDay = picked && insights.series.some((p) => p.day === picked) ? picked : insights.today;
  const shownPoint = insights.series.find((p) => p.day === shownDay);
  const shownViews = shownPoint ? shownPoint.views : shownDay === insights.today ? insights.todayViews : 0;
  const viewsWord = (n: number) => (n === 1 ? t('viewInsights.oneView') : t('viewInsights.nViews').replace('{n}', nf(n)));
  const mid = insights.series[Math.floor(insights.series.length / 2)];
  const sourceTotal = insights.sources.reduce((s, x) => s + x.count, 0);
  const trend = insights.trendPct;
  const conv = insights.conversion;

  const figures: Array<{ label: string; value: string; caption?: string; tone?: 'up' | 'down' }> = [
    { label: t('viewInsights.views'), value: nf(insights.totals.views) },
    { label: t('viewInsights.unique'), value: nf(insights.totals.unique) },
    {
      label: t('viewInsights.last7'),
      value: nf(insights.last7.views),
      caption: trend !== null ? t('viewInsights.trend', { pct: `${trend > 0 ? '+' : ''}${trend}%` }) : undefined,
      tone: trend === null ? undefined : trend >= 0 ? 'up' : 'down',
    },
    {
      label: t('viewInsights.conversion'),
      value: conv.rate !== null ? `${(conv.rate * 100).toFixed(conv.rate < 0.1 ? 1 : 0)}%` : '–',
      caption:
        conv.rate !== null
          ? t('viewInsights.conversionCaption', { tickets: nf(conv.tickets), visitors: nf(conv.visitors) })
          : t('viewInsights.notEnough'),
    },
  ];

  return (
    <View style={styles.card}>
      <Text style={styles.takeaway}>{takeaway}</Text>

      <View style={styles.grid}>
        {figures.map((f) => (
          <View key={f.label} style={styles.figure}>
            <Text style={styles.figureLabel} numberOfLines={1}>
              {f.label}
            </Text>
            <Text style={styles.figureValue}>{f.value}</Text>
            {f.caption ? (
              <Text
                style={[styles.figureCaption, f.tone === 'up' && styles.up, f.tone === 'down' && styles.down]}
                numberOfLines={2}
              >
                {f.caption}
              </Text>
            ) : null}
          </View>
        ))}
      </View>

      {/* The day being read: today, or the bar last tapped. */}
      <Text style={styles.readout} accessibilityLiveRegion="polite">
        <Text style={styles.readoutDay}>
          {shownDay === insights.today ? t('viewInsights.today') : day(shownDay, 'EEEE, MMM d')}
        </Text>
        {' · '}
        {viewsWord(shownViews)}
      </Text>
      <View style={styles.chart} accessibilityLabel={t('viewInsights.chartLabel')}>
        {insights.series.map((p) => {
          const isToday = p.day === insights.today;
          const isPicked = p.day === shownDay;
          const h = p.views > 0 ? Math.max(6, Math.round((p.views / max) * 100)) : 3;
          return (
            <Pressable
              key={p.day}
              style={styles.barHit}
              onPress={() => setPicked(p.day === picked ? null : p.day)}
              hitSlop={{ top: 8, bottom: 8 }}
              accessibilityRole="button"
              accessibilityLabel={`${day(p.day, 'EEEE, MMM d')}: ${viewsWord(p.views)}`}
              accessibilityState={{ selected: isPicked }}
            >
              <View
                style={[
                  styles.bar,
                  { height: `${h}%` },
                  isPicked ? styles.barPicked : isToday ? styles.barToday : p.views > 0 ? styles.barOn : styles.barOff,
                ]}
              />
            </Pressable>
          );
        })}
      </View>
      <View style={styles.axis}>
        <Text style={styles.axisLabel}>{insights.series[0] ? day(insights.series[0].day, 'MMM d') : ''}</Text>
        <Text style={styles.axisLabel}>{mid ? day(mid.day, 'MMM d') : ''}</Text>
        <Text style={[styles.axisLabel, styles.axisToday]}>
          {insights.today ? `${day(insights.today, 'MMM d')} · ${t('viewInsights.todayLower')}` : ''}
        </Text>
      </View>

      <Text style={styles.subhead}>{t('viewInsights.sourcesTitle')}</Text>
      {sourceTotal === 0 ? (
        <Text style={styles.note}>{t('viewInsights.sourcesEmpty')}</Text>
      ) : (
        insights.sources.map((s) => {
          const share = s.count / sourceTotal;
          return (
            <View key={s.source} style={styles.sourceRow}>
              <View style={styles.sourceHead}>
                <Text style={styles.sourceName} numberOfLines={1}>
                  {t(`viewInsights.source.${s.source}`)}
                </Text>
                <Text style={styles.sourceValue}>
                  {nf(s.count)} <Text style={styles.sourcePct}>{Math.round(share * 100)}%</Text>
                </Text>
              </View>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${Math.max(share * 100, 2)}%` }]} />
              </View>
            </View>
          );
        })
      )}

      {insights.saves !== null || insights.newFollowers !== null ? (
        <View style={styles.pills}>
          {insights.saves !== null ? (
            <Text style={styles.pill}>
              {t('viewInsights.saves')} <Text style={styles.pillValue}>{nf(insights.saves)}</Text>
            </Text>
          ) : null}
          {insights.newFollowers !== null ? (
            <Text style={styles.pill}>
              {t('viewInsights.followers')} <Text style={styles.pillValue}>{nf(insights.newFollowers)}</Text>
            </Text>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.footnote}>{t('viewInsights.note')}</Text>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.lg,
      padding: spacing.lg,
    },
    takeaway: {
      fontSize: 15,
      lineHeight: 21,
      color: colors.text,
    },
    grid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      marginTop: 14,
      rowGap: 12,
    },
    figure: {
      width: '50%',
      paddingRight: 8,
    },
    figureLabel: {
      fontSize: 11,
      fontWeight: '600',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textSecondary,
    },
    figureValue: {
      marginTop: 2,
      fontSize: 20,
      fontWeight: '600',
      color: colors.text,
      fontVariant: ['tabular-nums'],
    },
    figureCaption: {
      marginTop: 2,
      fontSize: 12,
      color: colors.textSecondary,
    },
    up: { color: colors.primary },
    down: { color: colors.error },
    chart: {
      marginTop: 8,
      height: 72,
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 2,
    },
    barHit: {
      flex: 1,
      height: '100%',
      justifyContent: 'flex-end',
    },
    bar: {
      width: '100%',
      borderRadius: radius.sm,
    },
    barPicked: { backgroundColor: colors.text },
    readout: {
      marginTop: 18,
      fontSize: 13,
      color: colors.textSecondary,
      fontVariant: ['tabular-nums'],
    },
    readoutDay: { color: colors.text, fontWeight: '600' },
    barToday: { backgroundColor: colors.primary },
    // Grey steps from the theme (the ported ink rgba(27,31,28,…) vanished on black).
    barOn: { backgroundColor: colors.textTertiary },
    barOff: { backgroundColor: colors.surfaceRaised },
    axis: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginTop: 6,
    },
    axisLabel: {
      fontSize: 11,
      color: colors.textTertiary,
      fontVariant: ['tabular-nums'],
    },
    axisToday: {
      color: colors.primary,
      fontWeight: '600',
    },
    subhead: {
      marginTop: 18,
      marginBottom: 8,
      fontSize: 11,
      fontWeight: '600',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
      color: colors.textSecondary,
    },
    note: {
      fontSize: 13,
      lineHeight: 19,
      color: colors.textSecondary,
    },
    sourceRow: { marginBottom: 10 },
    sourceHead: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'baseline',
      gap: 12,
      marginBottom: 4,
    },
    sourceName: { flex: 1, fontSize: 14, color: colors.text },
    sourceValue: { fontSize: 14, fontWeight: '600', color: colors.text, fontVariant: ['tabular-nums'] },
    sourcePct: { fontWeight: '400', color: colors.textTertiary },
    track: {
      height: 5,
      borderRadius: radius.sm,
      backgroundColor: colors.surfaceRaised,
      overflow: 'hidden',
    },
    fill: {
      height: '100%',
      borderRadius: radius.sm,
      backgroundColor: colors.textSecondary,
    },
    pills: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      columnGap: 16,
      rowGap: 4,
      marginTop: 12,
    },
    // Plain inline figures, no rounded pills (owner rule).
    pill: {
      fontSize: 13,
      color: colors.textSecondary,
    },
    pillValue: { fontWeight: '600', color: colors.text },
    footnote: {
      marginTop: 12,
      fontSize: 11,
      lineHeight: 16,
      color: colors.textTertiary,
    },
  });
