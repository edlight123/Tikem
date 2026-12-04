// Organizer "Requests" for one approval-list event: who asked to join, with
// their plus-ones and note; approve or decline one by one, or approve all.
// Built to Stitch screen 668ea553341444c7b0fefa1f19173533 (project
// 7258845792079223737). Spec: docs/specs/approval-lists-and-plus-ones.md.
//
// attend_requests has no client rules: everything goes through
// /api/organizer/events/{id}/requests (backendJson attaches the token).
//
// On a draw event (docs/specs/draws-and-bonus-entries.md) the screen is the
// draw: the numbers, Draw N, Close the draw, and tabs In the draw / Picked /
// Confirmed / Not picked. A row can still be approved by hand.

import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, StyleSheet, Text, TextInput, View } from 'react-native';
import { RouteProp, useFocusEffect, useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppAlert } from '../../components/AppAlert';
import { useI18n } from '../../contexts/I18nContext';
import { Skeleton } from '../../components/Skeleton';
import { Touchable } from '../../components/ui/Touchable';
import { Text as UIText } from '../../components/ui/Text';
import WhitePillCTA from '../../components/WhitePillCTA';
import PersonAvatar from '../../components/PersonAvatar';
import RequestStatusDot, { requestTone } from '../../components/RequestStatusDot';
import OrganizerScreenHeader from '../../components/organizer/OrganizerScreenHeader';
import SegmentedTabs from '../../components/organizer/SegmentedTabs';
import { useOverlayHeaderInset } from '../../components/OverlayHeader';
import { getEventById } from '../../lib/api/organizer';
import { AFTER_ALERT_MS } from '../../lib/moderationActions';
import {
  approveAllEventRequests,
  attendErrorKey,
  decideEventRequest,
  getEventRequests,
  type OrganizerAttendRequest,
  type OrganizerRequestsResponse,
} from '../../lib/attendRequests';
import { colors as T, font, radius, spacing } from '../../theme/tokens';
import { closeEventDraw, runEventDraw } from '../../lib/draws';
import { formatEventDateTime } from '../../lib/eventClock';

type DrawTab = 'in' | 'picked' | 'confirmed' | 'out';

function drawTabFor(status: string): DrawTab {
  if (status === 'selected' || status === 'confirming') return 'picked';
  if (status === 'approved') return 'confirmed';
  if (status === 'expired' || status === 'not_selected' || status === 'declined') return 'out';
  return 'in';
}

type RouteParams = { EventRequests: { eventId: string } };
type Tab = 'pending' | 'approved' | 'declined';

const STOP_CODES = new Set(['no_tickets_available', 'limited_availability', 'tier_sold_out']);

export default function EventRequestsScreen() {
  const route = useRoute<RouteProp<RouteParams, 'EventRequests'>>();
  const navigation = useNavigation<any>();
  const { eventId } = route.params;
  const insets = useSafeAreaInsets();
  const { height: headerH, onHeight } = useOverlayHeaderInset();
  const { t, language } = useI18n();
  const showAlert = useAppAlert();
  const [eventPlace, setEventPlace] = useState<any>(null);
  const [drawTab, setDrawTab] = useState<DrawTab>('in');
  const [drawCount, setDrawCount] = useState('');
  const [drawing, setDrawing] = useState(false);

  const [eventTitle, setEventTitle] = useState('');
  const [data, setData] = useState<OrganizerRequestsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<Tab>('pending');
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [approvingAll, setApprovingAll] = useState(false);

  const load = useCallback(async () => {
    try {
      const [event, res] = await Promise.all([getEventById(eventId), getEventRequests(eventId)]);
      setEventTitle(event?.title || '');
      setEventPlace(event ? { country: (event as any).country, timezone: (event as any).timezone, city: (event as any).city } : null);
      setData(res);
    } catch {
      showAlert(t('common.error'), t('attendRequests.errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [eventId, showAlert, t]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  };

  const counts = data?.counts || { pending: 0, approved: 0, declined: 0 };
  const drawSummary = data?.draw || null;
  const rows = useMemo(
    () =>
      drawSummary
        ? (data?.requests || [])
            .filter((r) => drawTabFor(r.status) === drawTab)
            .sort((a, b) => (drawTab === 'in' ? Number(b.entries || 1) - Number(a.entries || 1) : 0))
        : (data?.requests || []).filter((r) =>
            tab === 'pending' ? r.status === 'pending' || r.status === 'approving' : r.status === tab
          ),
    [data, tab, drawTab, drawSummary]
  );
  const drawCounts = useMemo(() => {
    const c: Record<DrawTab, number> = { in: 0, picked: 0, confirmed: 0, out: 0 };
    for (const r of data?.requests || []) c[drawTabFor(r.status)] += 1;
    return c;
  }, [data]);
  const locale = language === 'fr' ? 'fr-FR' : language === 'ht' ? 'fr-HT' : 'en-US';
  const deadline = (iso?: string | null) =>
    iso
      ? formatEventDateTime(iso, eventPlace, locale, { weekday: 'short', hour: 'numeric', minute: '2-digit' }, { weekday: 'short' })
      : '';

  const doDraw = async () => {
    if (drawing || !drawSummary) return;
    const n = Math.floor(Number(drawCount));
    setDrawing(true);
    try {
      const res = await runEventDraw(eventId, Number.isFinite(n) && n > 0 ? n : undefined);
      setDrawCount('');
      showAlert(
        t('draws.organizer.title'),
        t(res.picked === 1 ? 'draws.organizer.drawDoneOne' : 'draws.organizer.drawDoneOther', {
          count: res.picked,
          hours: drawSummary.confirmHours,
        })
      );
    } catch (err: any) {
      showAlert(t('common.error'), t(`attendRequests.errors.${attendErrorKey(err?.code)}`));
    } finally {
      setDrawing(false);
      load();
    }
  };

  const confirmCloseDraw = () => {
    showAlert(t('draws.organizer.close'), t('draws.organizer.closeBody'), [
      { text: t('draws.organizer.closeCancel'), style: 'cancel' },
      {
        text: t('draws.organizer.close'),
        style: 'destructive',
        onPress: async () => {
          setDrawing(true);
          try {
            const res = await closeEventDraw(eventId);
            setTimeout(
              () =>
                showAlert(
                  t('draws.organizer.title'),
                  t(res.notSelected === 1 ? 'draws.organizer.closeDoneOne' : 'draws.organizer.closeDoneOther', {
                    count: res.notSelected,
                  })
                ),
              AFTER_ALERT_MS
            );
          } catch (err: any) {
            setTimeout(
              () => showAlert(t('common.error'), t(`attendRequests.errors.${attendErrorKey(err?.code)}`)),
              AFTER_ALERT_MS
            );
          } finally {
            setDrawing(false);
            load();
          }
        },
      },
    ]);
  };

  const errorText = (code?: string | null) => t(`attendRequests.errors.${attendErrorKey(code)}`);

  const markBusy = (id: string, on: boolean) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const decide = async (r: OrganizerAttendRequest, action: 'approve' | 'decline') => {
    if (busyIds.has(r.id) || approvingAll) return;
    markBusy(r.id, true);
    try {
      await decideEventRequest(eventId, r.id, action);
    } catch (err: any) {
      // Chained after a confirm alert on decline: let it finish dismissing.
      setTimeout(() => showAlert(t('common.error'), errorText(err?.code)), action === 'decline' ? AFTER_ALERT_MS : 0);
    } finally {
      markBusy(r.id, false);
      load();
    }
  };

  const confirmDecline = (r: OrganizerAttendRequest) => {
    showAlert(
      t('attendRequests.organizer.declineTitle', { name: r.name || t('attendRequests.organizer.guestFallback') }),
      t('attendRequests.organizer.declineBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('attendRequests.organizer.decline'), style: 'destructive', onPress: () => decide(r, 'decline') },
      ]
    );
  };

  const confirmApproveAll = () => {
    if (approvingAll || counts.pending === 0) return;
    showAlert(t('attendRequests.organizer.approveAllTitle'), t('attendRequests.organizer.approveAllBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('attendRequests.organizer.approveAll', { count: counts.pending }),
        onPress: async () => {
          setApprovingAll(true);
          try {
            const res = await approveAllEventRequests(eventId);
            const soldOut = res.stoppedBecause && STOP_CODES.has(res.stoppedBecause);
            setTimeout(
              () =>
                showAlert(
                  t('attendRequests.organizer.title'),
                  [
                    t('attendRequests.organizer.approveAllDone', { approved: res.approved, failed: res.failed }),
                    soldOut ? t('attendRequests.organizer.approveAllSoldOut') : '',
                  ]
                    .filter(Boolean)
                    .join('\n')
                ),
              AFTER_ALERT_MS
            );
          } catch (err: any) {
            setTimeout(() => showAlert(t('common.error'), errorText(err?.code)), AFTER_ALERT_MS);
          } finally {
            setApprovingAll(false);
            load();
          }
        },
      },
    ]);
  };

  const ago = (iso: string | null) => {
    const ms = iso ? Date.now() - Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) return '';
    const min = Math.floor(ms / 60000);
    if (min < 1) return t('attendRequests.organizer.justNow');
    if (min < 60) return t('attendRequests.organizer.minutesAgo', { count: min });
    const h = Math.floor(min / 60);
    if (h < 24) return t('attendRequests.organizer.hoursAgo', { count: h });
    return t('attendRequests.organizer.daysAgo', { count: Math.floor(h / 24) });
  };

  const statusLabel = (status: string) =>
    status === 'selected' || status === 'confirming'
      ? t('draws.organizer.statusSelected')
      : status === 'expired'
        ? t('draws.organizer.statusExpired')
        : status === 'not_selected'
          ? t('draws.organizer.statusNotSelected')
          : drawSummary && (status === 'pending' || status === 'approving')
            ? t('draws.organizer.tabIn')
            : status === 'approved'
      ? t('attendRequests.organizer.statusApproved')
      : status === 'declined'
        ? t('attendRequests.organizer.statusDeclined')
        : t('attendRequests.organizer.statusPending');

  const renderDrawRow = ({ item }: { item: OrganizerAttendRequest }) => {
    const busy = busyIds.has(item.id) || item.status === 'approving' || drawing;
    const entries = Math.max(1, Number(item.entries || 1));
    const picked = item.status === 'selected' || item.status === 'confirming';
    const line = [
      t(entries === 1 ? 'draws.organizer.entriesOne' : 'draws.organizer.entriesOther', { count: entries }),
      item.plus_ones.length > 0 ? `+${item.plus_ones.length}` : '',
      picked && item.confirm_by ? t('draws.organizer.confirmBy', { time: deadline(item.confirm_by) }) : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return (
      <View style={styles.row}>
        <View style={styles.rowTop}>
          <PersonAvatar
            user={{ uid: item.requester_id, displayName: item.name || item.email, photoURL: item.avatar_url || undefined } as any}
            size={44}
          />
          <View style={styles.rowBody}>
            <Text style={styles.name} numberOfLines={1}>
              {item.name || item.email || t('attendRequests.organizer.guestFallback')}
            </Text>
            <Text style={styles.plusLine} numberOfLines={2}>
              {line}
            </Text>
          </View>
          <RequestStatusDot tone={picked ? 'pending' : requestTone(item.status)} label={statusLabel(item.status)} />
        </View>
        {item.status === 'pending' && !drawSummary?.closed && (
          <View style={styles.actions}>
            <View style={styles.actionCell}>
              <Touchable
                style={[styles.declineBtn, busy && styles.dim]}
                onPress={() => decide(item, 'approve')}
                disabled={busy}
                accessibilityRole="button"
              >
                {busyIds.has(item.id) ? (
                  <ActivityIndicator color={T.textPrimary} />
                ) : (
                  <Text style={styles.declineText}>{t('draws.organizer.pickByHand')}</Text>
                )}
              </Touchable>
            </View>
          </View>
        )}
      </View>
    );
  };

  const renderRow = ({ item }: { item: OrganizerAttendRequest }) => {
    const busy = busyIds.has(item.id) || item.status === 'approving' || approvingAll;
    const pending = item.status === 'pending' || item.status === 'approving';
    const plusLine =
      item.plus_ones.length > 0
        ? t('attendRequests.organizer.plusOnes', {
            count: item.plus_ones.length,
            names: item.plus_ones.map((p) => (p.phone ? `${p.first_name} · ${p.phone}` : p.first_name)).join(', '),
          })
        : t('attendRequests.organizer.solo');
    return (
      <View style={styles.row}>
        <View style={styles.rowTop}>
          <PersonAvatar
            user={{ uid: item.requester_id, displayName: item.name || item.email, photoURL: item.avatar_url || undefined } as any}
            size={44}
          />
          <View style={styles.rowBody}>
            <View style={styles.nameLine}>
              <Text style={styles.name} numberOfLines={1}>
                {item.name || item.email || t('attendRequests.organizer.guestFallback')}
              </Text>
              <Text style={styles.time}>{ago(item.created_at)}</Text>
            </View>
            <Text style={styles.plusLine} numberOfLines={2}>
              {plusLine}
            </Text>
          </View>
          <RequestStatusDot tone={requestTone(item.status)} label={statusLabel(item.status)} />
        </View>
        {!!item.note && <Text style={styles.note}>“{item.note}”</Text>}
        {pending && !!item.last_error && (
          <Text style={styles.lastError}>
            {t('attendRequests.organizer.lastError', { reason: errorText(item.last_error) })}
          </Text>
        )}
        {pending && (
          <View style={styles.actions}>
            {/* Flex shares on plain wrappers: Touchable styles its inner view. */}
            <View style={styles.actionCell}>
              <Touchable
                style={[styles.declineBtn, busy && styles.dim]}
                onPress={() => confirmDecline(item)}
                disabled={busy}
                accessibilityRole="button"
              >
                <Text style={styles.declineText}>{t('attendRequests.organizer.decline')}</Text>
              </Touchable>
            </View>
            <View style={styles.actionCell}>
              <Touchable
                style={[styles.approveBtn, busy && styles.dim]}
                onPress={() => decide(item, 'approve')}
                disabled={busy}
                accessibilityRole="button"
              >
                {busyIds.has(item.id) ? (
                  <ActivityIndicator color={T.onWhite} />
                ) : (
                  <Text style={styles.approveText}>{t('attendRequests.organizer.approve')}</Text>
                )}
              </Touchable>
            </View>
          </View>
        )}
      </View>
    );
  };

  const header = (
    <OrganizerScreenHeader
      title={drawSummary ? t('draws.organizer.title') : t('attendRequests.organizer.title')}
      subtitle={eventTitle || undefined}
      onBack={() => navigation.goBack()}
      overlay
      onHeight={onHeight}
    />
  );

  if (loading) {
    return (
      <View style={styles.container}>
        {header}
        <View style={{ paddingTop: headerH + spacing.lg, paddingHorizontal: spacing.lg }}>
          <Skeleton width="60%" height={16} radius={radius.sm} />
          <Skeleton width="100%" height={44} radius={radius.md} style={{ marginTop: spacing.lg }} />
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} width="100%" height={150} radius={radius.md} style={{ marginTop: spacing.md }} />
          ))}
        </View>
      </View>
    );
  }

  const drawHeader = drawSummary ? (
    <View>
      <Text style={styles.drawSubtitle}>{t('draws.organizer.subtitle')}</Text>
      {/* A fill, never a ring around an empty box. */}
      <View style={styles.drawCard}>
        <View style={styles.statGrid}>
          {[
            { label: t('draws.organizer.entrants'), value: drawSummary.entrants.toLocaleString(locale) },
            { label: t('draws.organizer.totalEntries'), value: drawSummary.totalEntries.toLocaleString(locale) },
            {
              label: t('draws.organizer.seatsAvailable'),
              value: drawSummary.seatsAvailable == null ? t('draws.organizer.noLimit') : String(drawSummary.seatsAvailable),
            },
            { label: t('draws.organizer.pickedWaiting'), value: String(drawSummary.selected) },
            { label: t('draws.organizer.confirmed'), value: String(drawSummary.confirmed) },
          ].map((s) => (
            <View key={s.label} style={styles.stat}>
              <UIText variant="eyebrow" numberOfLines={1}>
                {s.label}
              </UIText>
              <Text style={styles.statValue}>{s.value}</Text>
            </View>
          ))}
        </View>
        {drawSummary.closed ? (
          <View style={{ marginTop: spacing.lg }}>
            <RequestStatusDot tone="declined" label={t('draws.organizer.closed')} />
          </View>
        ) : (
          <>
            <Text style={styles.drawLabel}>{t('draws.organizer.countLabel')}</Text>
            <TextInput
              style={styles.countInput}
              value={drawCount}
              onChangeText={(v) => setDrawCount(v.replace(/[^0-9]/g, ''))}
              keyboardType="number-pad"
              placeholder={
                drawSummary.seatsAvailable != null ? String(drawSummary.seatsAvailable) : t('draws.organizer.countLabel')
              }
              placeholderTextColor={T.textTertiary}
              selectionColor={T.teal}
              maxLength={5}
            />
            <WhitePillCTA
              label={t('draws.organizer.draw')}
              onPress={doDraw}
              loading={drawing}
              disabled={
                drawSummary.pending === 0 ||
                (drawSummary.seatsAvailable == null ? !(Number(drawCount) > 0) : drawSummary.seatsAvailable <= 0)
              }
              style={{ marginTop: spacing.md }}
            />
            <Touchable
              style={[styles.declineBtn, { marginTop: spacing.sm }, drawing && styles.dim]}
              onPress={confirmCloseDraw}
              disabled={drawing}
              accessibilityRole="button"
            >
              <Text style={styles.declineText}>{t('draws.organizer.close')}</Text>
            </Touchable>
          </>
        )}
      </View>
      <View style={styles.tabs}>
        <SegmentedTabs
          value={drawTab}
          onChange={(key) => setDrawTab(key as DrawTab)}
          tabs={[
            { key: 'in', label: t('draws.organizer.tabIn'), count: drawCounts.in },
            { key: 'picked', label: t('draws.organizer.tabPicked'), count: drawCounts.picked },
            { key: 'confirmed', label: t('draws.organizer.tabConfirmed'), count: drawCounts.confirmed },
            { key: 'out', label: t('draws.organizer.tabOut'), count: drawCounts.out },
          ]}
        />
      </View>
    </View>
  ) : null;

  const emptyText = drawSummary
    ? drawTab === 'in'
      ? t('draws.organizer.emptyIn')
      : t('draws.organizer.emptyOther')
    : tab === 'pending'
      ? t('attendRequests.organizer.emptyPending')
      : tab === 'approved'
        ? t('attendRequests.organizer.emptyApproved')
        : t('attendRequests.organizer.emptyDeclined');

  return (
    <View style={styles.container}>
      {header}
      <FlatList
        data={rows}
        keyExtractor={(r) => r.id}
        renderItem={drawSummary ? renderDrawRow : renderRow}
        contentContainerStyle={{
          paddingTop: headerH + spacing.lg,
          paddingHorizontal: spacing.lg,
          paddingBottom: insets.bottom + 32,
        }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={T.textPrimary} progressViewOffset={headerH} />
        }
        ListHeaderComponent={
          drawHeader || <View>
            <UIText variant="eyebrow">
              {t('attendRequests.organizer.stats', {
                pending: counts.pending,
                approved: counts.approved,
                declined: counts.declined,
              })}
            </UIText>
            {data && !data.requiresApproval && (
              <Text style={styles.notice}>{t('attendRequests.organizer.notEnabled')}</Text>
            )}
            <View style={styles.tabs}>
              <SegmentedTabs
                value={tab}
                onChange={(key) => setTab(key as Tab)}
                tabs={[
                  { key: 'pending', label: t('attendRequests.organizer.tabPending'), count: counts.pending },
                  { key: 'approved', label: t('attendRequests.organizer.tabApproved'), count: counts.approved },
                  { key: 'declined', label: t('attendRequests.organizer.tabDeclined'), count: counts.declined },
                ]}
              />
            </View>
            {tab === 'pending' && counts.pending > 0 && (
              <WhitePillCTA
                label={t('attendRequests.organizer.approveAll', { count: counts.pending })}
                onPress={confirmApproveAll}
                loading={approvingAll}
                style={{ marginBottom: spacing.lg }}
              />
            )}
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: spacing.md }} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{emptyText}</Text>
          </View>
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: T.bg },
  drawSubtitle: { fontSize: 13, lineHeight: 19, color: T.textSecondary, marginBottom: spacing.lg },
  drawCard: { backgroundColor: T.surface, borderRadius: radius.md, padding: spacing.lg },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', rowGap: spacing.lg },
  stat: { width: '50%', paddingRight: spacing.md },
  statValue: { marginTop: 4, fontSize: 20, fontWeight: '700', color: T.textPrimary, fontVariant: ['tabular-nums'] },
  drawLabel: { marginTop: spacing.xl, fontSize: 12, color: T.textSecondary },
  countInput: {
    marginTop: spacing.sm,
    height: 44,
    borderRadius: radius.md,
    backgroundColor: T.surfaceRaised,
    paddingHorizontal: spacing.md,
    fontSize: 16,
    color: T.textPrimary,
  },
  notice: { marginTop: spacing.md, fontSize: 13, lineHeight: 18, color: T.amber },
  tabs: { marginTop: spacing.lg, marginBottom: spacing.lg },
  // A fill, never a ring around an empty box.
  row: { backgroundColor: T.surface, borderRadius: radius.md, padding: spacing.lg },
  rowTop: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md },
  rowBody: { flex: 1, minWidth: 0 },
  nameLine: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  name: { flexShrink: 1, fontSize: 15, fontWeight: '700', color: T.textPrimary },
  time: { fontSize: 12, color: T.textTertiary },
  plusLine: { marginTop: 4, fontSize: 13, color: T.textSecondary },
  note: { marginTop: spacing.md, fontSize: 13, lineHeight: 20, fontStyle: 'italic', color: T.textSecondary },
  lastError: { marginTop: spacing.sm, fontSize: 12, color: T.red },
  actions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg },
  actionCell: { flex: 1 },
  declineBtn: {
    height: 44,
    borderRadius: radius.button,
    backgroundColor: T.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  declineText: { fontSize: 15, fontWeight: '600', color: T.textPrimary },
  approveBtn: {
    height: 44,
    borderRadius: radius.button,
    backgroundColor: T.white,
    alignItems: 'center',
    justifyContent: 'center',
  },
  approveText: { fontSize: 15, fontWeight: '700', color: T.onWhite },
  dim: { opacity: 0.45 },
  empty: { paddingVertical: spacing.xxl, alignItems: 'center' },
  emptyTitle: { fontFamily: font.serif, fontSize: 22, color: T.textPrimary },
});
