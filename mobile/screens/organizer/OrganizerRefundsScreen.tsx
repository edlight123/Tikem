import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
} from 'react-native';
import { radius } from '../../theme/tokens';
import { useAppAlert } from '../../components/AppAlert';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../contexts/ThemeContext';
import { useActiveOrg } from '../../lib/activeOrg';
import { useI18n } from '../../contexts/I18nContext';
import { backendFetch } from '../../lib/api/backend';
import { useLocaleFormat } from '../../lib/format';
import { RADIUS } from '../../config/brand';
import EmptyState from '../../components/EmptyState';
import StatusChip from '../../components/StatusChip';
import { Skeleton } from '../../components/Skeleton';
import OrganizerScreenHeader from '../../components/organizer/OrganizerScreenHeader';
import { useOverlayHeaderInset } from '../../components/OverlayHeader';
import SegmentedTabs from '../../components/organizer/SegmentedTabs';
import { Receipt } from 'lucide-react-native';
import { safeFormatForLanguage } from '../../lib/dates';

/** A row from GET /api/organizer/refunds (lib/organizer/refundRequests.ts on the web). */
interface RefundRequest {
  id: string;
  ticket_id: string;
  event_title: string;
  attendee_email: string;
  attendee_name: string;
  /** Face value paid, in `currency` (the event/ticket currency). */
  amount: number;
  currency?: string;
  reason: string;
  /** When the buyer asked. */
  created_at: string | null;
  status: 'pending' | 'approved' | 'denied' | 'under_review';
}

type RefundFilter = 'pending' | 'processed' | 'all';

interface RefundPage {
  refunds: RefundRequest[];
  nextCursor: string | null;
  counts?: { pending: number; processed: number; all: number };
}

export default function OrganizerRefundsScreen({ navigation }: any) {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  // Acting org (own or a team's), not the signed-in uid: lib/activeOrg.ts. The
  // route reads it from the X-Tikem-Org header backendFetch sends.
  const { orgId } = useActiveOrg();
  const { t, language } = useI18n();
  const showAlert = useAppAlert();
  const { formatMoney } = useLocaleFormat();
  const insets = useSafeAreaInsets();
  const { height: headerH, onHeight } = useOverlayHeaderInset();
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [processing, setProcessing] = useState<string | null>(null);
  const [refundRequests, setRefundRequests] = useState<RefundRequest[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [filter, setFilter] = useState<RefundFilter>('pending');
  // Drops a response that lands after the tab or org changed.
  const requestSeq = useRef(0);

  // One page of the org's refund requests for the current tab. The server
  // checks access (the org's owner, admins and managers) and filters; the
  // screen no longer reads Firestore directly.
  const fetchPage = useCallback(
    async (cursor: string | null): Promise<RefundPage> => {
      const params = [`status=${filter}`, 'limit=30'];
      if (cursor) params.push(`cursor=${encodeURIComponent(cursor)}`);
      const response = await backendFetch(`/api/organizer/refunds?${params.join('&')}`);
      if (!response.ok) throw new Error(`refunds ${response.status}`);
      return (await response.json()) as RefundPage;
    },
    [filter]
  );

  const loadData = useCallback(async () => {
    if (!orgId) return;
    const seq = ++requestSeq.current;
    try {
      const data = await fetchPage(null);
      if (seq !== requestSeq.current) return;
      setRefundRequests(Array.isArray(data.refunds) ? data.refunds : []);
      setNextCursor(data.nextCursor || null);
      setPendingCount(Number(data.counts?.pending) || 0);
      setLoadFailed(false);
    } catch (error) {
      console.error('Error loading refunds:', error);
      if (seq === requestSeq.current) setLoadFailed(true);
    } finally {
      if (seq === requestSeq.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [orgId, fetchPage]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const data = await fetchPage(nextCursor);
      if (seq !== requestSeq.current) return;
      setRefundRequests((prev) => [...prev, ...(Array.isArray(data.refunds) ? data.refunds : [])]);
      setNextCursor(data.nextCursor || null);
    } catch (error) {
      console.error('Error loading more refunds:', error);
      showAlert(t('common.error'), t('refunds.loadFailed'));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData]);

  const onRefresh = () => {
    setRefreshing(true);
    loadData();
  };

  const handleProcessRefund = async (ticketId: string, action: 'approve' | 'deny') => {
    showAlert(
      action === 'approve' 
        ? (t('refunds.approveTitle') || 'Approve Refund')
        : (t('refunds.denyTitle') || 'Deny Refund'),
      action === 'approve'
        ? (t('refunds.approveBody') || 'This will initiate a refund to the customer. Continue?')
        : (t('refunds.denyBody') || 'Are you sure you want to deny this refund request?'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.confirm') || 'Confirm',
          style: action === 'deny' ? 'destructive' : 'default',
          onPress: async () => {
            setProcessing(ticketId);
            try {
              const response = await backendFetch('/api/refunds/process', {
                method: 'POST',
                body: JSON.stringify({
                  ticketId,
                  action,
                }),
              });

              const data = await response.json();

              if (!response.ok) {
                throw new Error(data.error || 'Failed to process refund');
              }

              showAlert(
                t('common.success'),
                response.status === 202
                  ? data.reviewReason === 'haiti_manual_approval'
                    ? t('refunds.sentForReviewHaiti')
                    : t('refunds.sentForReview')
                  : action === 'approve'
                  ? (t('refunds.approvedSuccess') || 'Refund approved and processed')
                  : (t('refunds.deniedSuccess') || 'Refund request denied')
              );

              // Reload data
              loadData();
            } catch (error: any) {
              console.error('Error processing refund:', error);
              showAlert(t('common.error'), error.message || 'Failed to process refund');
            } finally {
              setProcessing(null);
            }
          },
        },
      ]
    );
  };

  // The server filters by tab: these are already the current tab's rows.
  const filteredRequests = refundRequests;

  if (loading) {
    return (
      <SafeAreaView style={styles.container} edges={['bottom']}>
        {/* Same overlay header as the loaded branch so the chrome doesn't jump
            from an in-flow bar to a floating blur when data lands. */}
        <OrganizerScreenHeader
          title={t('refunds.title') || 'Refund Requests'}
          onBack={() => navigation.goBack()}
          overlay
          onHeight={onHeight}
        />
        {/* The tabs row reserves the floating header's height, like when loaded. */}
        <View style={[styles.tabsWrap, { marginTop: headerH }]}>
          <View style={styles.tabsSkeletonRow}>
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} width={92} height={36} radius={4} />
            ))}
          </View>
        </View>
        {/* Request cards: title+chip header, three detail rows, reason box,
            and the approve/deny action row. */}
        {[0, 1].map((i) => (
          <View key={i} style={styles.requestCard}>
            <View style={styles.requestHeader}>
              <Skeleton width="55%" height={16} radius={4} />
              <Skeleton width={70} height={22} radius={4} />
            </View>
            <View style={styles.requestDetails}>
              {['62%', '38%', '52%'].map((w, j) => (
                <Skeleton key={j} width={w as `${number}%`} height={16} radius={4} />
              ))}
            </View>
            <Skeleton width="100%" height={58} radius={radius.sm} style={{ marginTop: 12 }} />
            <View style={styles.actionButtons}>
              <Skeleton height={44} radius={radius.sm} style={{ flex: 1 }} />
              <Skeleton height={44} radius={radius.sm} style={{ flex: 1 }} />
            </View>
          </View>
        ))}
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container} edges={['bottom']}>
      {/* Header */}
      <OrganizerScreenHeader
        title={t('refunds.title') || 'Refund Requests'}
        onBack={() => navigation.goBack()}
        right={
          pendingCount > 0 ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{pendingCount}</Text>
            </View>
          ) : undefined
        }
        overlay
        onHeight={onHeight}
      />

      {/* Filter Tabs — neutral segmented emphasis, no teal fill.
          The tabs are static, so THEY carry the floating header's reserved
          height; the list below is untouched. */}
      <View style={[styles.tabsWrap, { marginTop: headerH }]}>
        <SegmentedTabs
          tabs={[
            { key: 'pending', label: t('refunds.pending') || 'Pending', count: pendingCount > 0 ? pendingCount : undefined },
            { key: 'processed', label: t('refunds.processed') || 'Processed' },
            { key: 'all', label: t('refunds.all') || 'All' },
          ]}
          value={filter}
          onChange={(k: string) => {
            if (k === filter) return;
            setLoading(true);
            setRefundRequests([]);
            setNextCursor(null);
            setFilter(k as RefundFilter);
          }}
        />
      </View>

      <ScrollView
        style={styles.scrollView}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
      >
        {filteredRequests.length === 0 ? (
          <EmptyState
            icon={Receipt}
            title={loadFailed
              ? t('refunds.loadFailed')
              : filter === 'pending'
              ? t('refunds.noPending')
              : t('refunds.noRequests')}
          />
        ) : (
          filteredRequests.map((request) => (
            <View key={request.id} style={styles.requestCard}>
              <View style={styles.requestHeader}>
                <Text style={styles.eventTitle} numberOfLines={1}>{request.event_title}</Text>
                <StatusChip
                  status={
                    request.status === 'pending'
                      ? 'actionNeeded'
                      : request.status === 'under_review'
                      ? 'pending'
                      : request.status === 'approved'
                      ? 'success'
                      : 'error'
                  }
                  label={
                    request.status === 'pending'
                      ? t('refunds.statusPending')
                      : request.status === 'under_review'
                      ? (t('refunds.statusUnderReview') || 'Under review')
                      : request.status === 'approved'
                      ? (t('refunds.statusApproved') || 'Approved')
                      : (t('refunds.statusDenied') || 'Denied')
                  }
                />
              </View>

              <View style={styles.requestDetails}>
                <View style={styles.detailRow}>
                  <Ionicons name="person-outline" size={16} color={colors.textSecondary} />
                  <Text style={styles.detailText} numberOfLines={1}>{request.attendee_name || request.attendee_email}</Text>
                </View>
                <View style={styles.detailRow}>
                  <Ionicons name="cash-outline" size={16} color={colors.textSecondary} />
                  <Text style={styles.detailText}>{formatMoney(request.amount, { currency: request.currency })}</Text>
                </View>
                <View style={styles.detailRow}>
                  <Ionicons name="time-outline" size={16} color={colors.textSecondary} />
                  <Text style={styles.detailText}>
                    {request.created_at && safeFormatForLanguage(request.created_at, 'MMM dd, yyyy h:mm a', language)}
                  </Text>
                </View>
              </View>

              <View style={styles.reasonBox}>
                <Text style={styles.reasonLabel}>{t('refunds.reason') || 'Reason'}:</Text>
                <Text style={styles.reasonText}>{request.reason || 'No reason provided'}</Text>
              </View>

              {request.status === 'pending' && (
                <View style={styles.actionButtons}>
                  <TouchableOpacity
                    style={[styles.actionButton, styles.denyButton]}
                    onPress={() => handleProcessRefund(request.ticket_id, 'deny')}
                    disabled={processing === request.ticket_id}
                  >
                    {processing === request.ticket_id ? (
                      <ActivityIndicator size="small" color={colors.error} />
                    ) : (
                      <>
                        <Ionicons name="close-circle" size={18} color={colors.error} />
                        <Text style={styles.denyButtonText}>{t('refunds.deny') || 'Deny'}</Text>
                      </>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.actionButton, styles.approveButton]}
                    onPress={() => handleProcessRefund(request.ticket_id, 'approve')}
                    disabled={processing === request.ticket_id}
                  >
                    {processing === request.ticket_id ? (
                      <ActivityIndicator size="small" color={colors.white} />
                    ) : (
                      <>
                        <Ionicons name="checkmark-circle" size={18} color={colors.white} />
                        <Text style={styles.approveButtonText}>{t('refunds.approve') || 'Approve'}</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
              )}
            </View>
          ))
        )}

        {nextCursor ? (
          <TouchableOpacity
            style={styles.loadMore}
            onPress={loadMore}
            disabled={loadingMore}
            accessibilityRole="button"
          >
            {loadingMore ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : (
              <Text style={styles.loadMoreText}>{t('refunds.loadMore')}</Text>
            )}
          </TouchableOpacity>
        ) : null}

        <View style={{ height: 40 + insets.bottom }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) => StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  badge: {
    backgroundColor: colors.error,
    borderRadius: radius.chip,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  badgeText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.white,
  },
  tabsWrap: {
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  tabsSkeletonRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 4,
  },
  scrollView: {
    flex: 1,
  },
  loadMore: {
    marginTop: 16,
    marginHorizontal: 16,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.sm,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  loadMoreText: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
  },
  requestCard: {
    margin: 16,
    marginBottom: 0,
    padding: 16,
    backgroundColor: colors.surface,
    borderRadius: RADIUS.xl,
    borderWidth: 1,
    borderColor: colors.border,
  },
  requestHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  eventTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
    marginRight: 8,
  },
  requestDetails: {
    gap: 8,
  },
  detailRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  detailText: {
    flex: 1,
    fontSize: 15,
    color: colors.textSecondary,
    marginLeft: 8,
  },
  reasonBox: {
    marginTop: 12,
    padding: 12,
    backgroundColor: colors.background,
    borderRadius: radius.sm,
  },
  reasonLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: 4,
  },
  reasonText: {
    fontSize: 15,
    color: colors.text,
    lineHeight: 20,
  },
  actionButtons: {
    flexDirection: 'row',
    marginTop: 16,
    gap: 12,
  },
  actionButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: radius.sm,
    gap: 6,
  },
  denyButton: {
    backgroundColor: colors.error + '15',
    borderWidth: 1,
    borderColor: colors.error + '30',
  },
  denyButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.error,
  },
  approveButton: {
    backgroundColor: colors.success,
  },
  approveButtonText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.white,
  },
});
