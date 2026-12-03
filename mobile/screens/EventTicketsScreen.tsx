import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  ScrollView,
  StyleSheet,
    TouchableOpacity,
  Animated,
  StatusBar,
  Dimensions,
  NativeScrollEvent,
  NativeSyntheticEvent,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { collection, query, where, getDocs } from 'firebase/firestore';
import { getEventDocsByIds } from '../lib/privateEvent';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { db } from '../config/firebase';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { useTheme } from '../contexts/ThemeContext';
import { ArrowLeft } from 'lucide-react-native';
import TicketPassCard from '../components/TicketPassCard';
import ChangeNoticeLines from '../components/tickets/ChangeNoticeLines';
import QRCodeModal from '../components/QRCodeModal';
import TransferTicketModal from '../components/TransferTicketModal';
import { TicketPassSkeleton } from '../components/Skeleton';
import { ticketQrValue } from '../lib/ticket';
import { countsTowardAttendance } from '../lib/profileStats';
import { useMaxBrightnessWhileFocused } from '../lib/useMaxBrightness';
import { colors as T, font } from '../theme/tokens';
import { useAppAlert } from '../components/AppAlert';
import { backendJson } from '../lib/api/backend';

const { width: SCREEN_WIDTH } = Dimensions.get('window');

export default function EventTicketsScreen({ route, navigation }: any) {
  const { colors } = useTheme();
  const { eventId } = route.params;
  const { user } = useAuth();
  const { t } = useI18n();
  // Max out brightness on the pass so the QR scans at a dim door; restore on leave.
  useMaxBrightnessWhileFocused();
  const [event, setEvent] = useState<any>(null);
  const [tickets, setTickets] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [qrModalVisible, setQrModalVisible] = useState(false);
  const [selectedTicket, setSelectedTicket] = useState<any>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [transferModalVisible, setTransferModalVisible] = useState(false);
  const [ticketToTransfer, setTicketToTransfer] = useState<any>(null);
  // Hooks for Cancel RSVP. They MUST sit up here, above the loading/empty
  // early returns: declared below them, the first render skipped them and the
  // next one crashed with "rendered more hooks" (opening the Scholars tickets).
  const showAlert = useAppAlert();
  const [cancelling, setCancelling] = useState(false);
  
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(20)).current;
  const flatListRef = useRef<FlatList>(null);

  useEffect(() => {
    fetchEventAndTickets();
  }, [eventId]);

  useEffect(() => {
    if (!loading && event) {
      // Animate card entrance
      Animated.parallel([
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 600,
          useNativeDriver: true,
        }),
        Animated.timing(slideAnim, {
          toValue: 0,
          duration: 600,
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [loading, event]);

  const cacheKey = `event_tickets_cache_${eventId}_${user?.uid ?? ''}`;

  // Paint the last saved event + tickets. Returns true when a copy was found.
  const restoreFromCache = async (): Promise<boolean> => {
    try {
      const raw = await AsyncStorage.getItem(cacheKey);
      if (!raw) return false;
      const c = JSON.parse(raw);
      if (c?.event) {
        setEvent({
          ...c.event,
          start_datetime: c.event.start_datetime ? new Date(c.event.start_datetime) : null,
          end_datetime: c.event.end_datetime ? new Date(c.event.end_datetime) : null,
        });
      }
      // A cancelled or refunded ticket is not a pass, even from an older saved copy.
      if (Array.isArray(c?.tickets)) setTickets(c.tickets.filter((tk: any) => countsTowardAttendance(tk?.status)));
      return true;
    } catch {
      return false;
    }
  };

  const fetchEventAndTickets = async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    try {
      // Fetch event details
      // A private event is read with the holder's pass (lib/privateEvent).
      const eventSnapshot = await getEventDocsByIds([eventId]);

      let resolvedEvent: any = null;
      // Firestore runs on a memory-only cache here: offline, getDocs resolves
      // from the (often empty) session cache instead of throwing.
      let fromCache = eventSnapshot.fromCache;
      if (eventSnapshot.docs.length) {
        const eventDoc = eventSnapshot.docs[0];
        const eventData: any = eventDoc.data();
        resolvedEvent = {
          id: eventDoc.id,
          ...eventData,
          start_datetime: eventData.start_datetime?.toDate ? eventData.start_datetime.toDate() : new Date(eventData.start_datetime),
          end_datetime: eventData.end_datetime?.toDate ? eventData.end_datetime.toDate() : new Date(eventData.end_datetime),
        };
        setEvent(resolvedEvent);
      }

      // Fetch tickets for this event and user. Paid tickets are stamped with
      // `attendee_id` while free/legacy tickets use `user_id`, so query BOTH
      // fields and merge de-duplicated by doc id.
      const [byUserId, byAttendeeId] = await Promise.all([
        getDocs(query(
          collection(db, 'tickets'),
          where('event_id', '==', eventId),
          where('user_id', '==', user.uid)
        )),
        getDocs(query(
          collection(db, 'tickets'),
          where('event_id', '==', eventId),
          where('attendee_id', '==', user.uid)
        )),
      ]);
      if (byUserId.metadata.fromCache || byAttendeeId.metadata.fromCache) fromCache = true;
      const ticketDocsById = new Map<string, any>();
      [...byUserId.docs, ...byAttendeeId.docs].forEach(doc => {
        if (!ticketDocsById.has(doc.id)) ticketDocsById.set(doc.id, doc);
      });
      // Only passes that still work: valid, or already scanned. A cancelled or
      // refunded ticket (a given-back RSVP) must not show a live QR.
      const ticketsData = Array.from(ticketDocsById.values())
        .map(doc => ({
          id: doc.id,
          ...doc.data(),
        }))
        .filter((tk: any) => countsTowardAttendance(tk.status));

      if (fromCache) {
        // Offline: prefer the saved copy so the passes still open at the door,
        // and never overwrite it with this possibly empty read.
        const restored = await restoreFromCache();
        if (!restored && ticketsData.length) setTickets(ticketsData);
        return;
      }

      setTickets(ticketsData);

      // A live read with no passes left (all cancelled) must not leave the old cached passes to be
      // reopened offline with a valid-looking QR.
      if (!ticketsData.length) AsyncStorage.removeItem(cacheKey).catch(() => {});

      // Cache event + tickets so the QR passes still open with no signal.
      if (resolvedEvent && ticketsData.length) {
        try {
          await AsyncStorage.setItem(cacheKey, JSON.stringify({
            event: {
              ...resolvedEvent,
              start_datetime: resolvedEvent.start_datetime ? resolvedEvent.start_datetime.toISOString() : null,
              end_datetime: resolvedEvent.end_datetime ? resolvedEvent.end_datetime.toISOString() : null,
            },
            tickets: ticketsData,
          }));
        } catch {}
      }
    } catch (error) {
      console.error('Error fetching event and tickets:', error);
      // Offline (or no session cache) — fall back to the last cached copy so the
      // attendee can still pull up their pass/QR at the door.
      await restoreFromCache();
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={['top', 'bottom']}>
        {/* The loaded page's top bar, with its working back button. */}
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <ArrowLeft size={24} color={colors.white} />
          </TouchableOpacity>
        </View>
        <TicketPassSkeleton />
      </SafeAreaView>
    );
  }

  if (!event || tickets.length === 0) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.header}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <ArrowLeft size={24} color={colors.white} />
          </TouchableOpacity>
        </View>
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>{t('eventTickets.noneFound')}</Text>
        </View>
      </SafeAreaView>
    );
  }

  const handleQRPress = (ticket: any) => {
    setSelectedTicket(ticket);
    setQrModalVisible(true);
  };

  const handleViewEvent = () => {
    navigation.navigate('EventDetail', { eventId: event.id });
  };

  // Free RSVPs can be given back before the event starts (owner: "there's no
  // way to cancel my RSVP"). Paid tickets go through refunds instead.
  const startMs = event?.start_datetime
    ? (typeof event.start_datetime?.toDate === 'function' ? event.start_datetime.toDate() : new Date(event.start_datetime)).getTime()
    : NaN;
  const canCancelRsvp =
    tickets.length > 0 &&
    (!Number.isFinite(startMs) || startMs > Date.now()) &&
    tickets.every((tk) => Number(tk.price_paid ?? 0) === 0) &&
    tickets.some((tk) => !(tk.checked_in === true || tk.checked_in_at));
  const confirmCancelRsvp = () => {
    showAlert(t('tickets.cancelRsvp.title'), '', [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('tickets.cancelRsvp.confirm'),
        style: 'destructive',
        onPress: async () => {
          setCancelling(true);
          try {
            await backendJson('/api/tickets/cancel-rsvp', {
              method: 'POST',
              body: JSON.stringify({ eventId: event?.id || route?.params?.eventId }),
            });
            navigation.goBack();
          } catch {
            showAlert(t('common.error'), t('tickets.cancelRsvp.failed'));
          } finally {
            setCancelling(false);
          }
        },
      },
    ]);
  };

  const handleTransferPress = (ticket: any) => {
    setTicketToTransfer(ticket);
    setTransferModalVisible(true);
  };

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const offsetX = event.nativeEvent.contentOffset.x;
    const index = Math.round(offsetX / SCREEN_WIDTH);
    setCurrentIndex(index);
  };

  const renderTicket = ({ item, index }: { item: any; index: number }) => (
    <View style={styles.pageContainer}>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={styles.pageScroll}
      >
        <TicketPassCard
          ticket={item}
          event={event}
          user={user}
          ticketNumber={tickets.length > 1 ? index + 1 : undefined}
          onQRPress={() => handleQRPress(item)}
          onViewEvent={handleViewEvent}
          onTransferPress={() => handleTransferPress(item)}
        />
        <ChangeNoticeLines event={event} />
        {canCancelRsvp ? (
          <TouchableOpacity
            style={styles.cancelRsvp}
            onPress={confirmCancelRsvp}
            disabled={cancelling}
            accessibilityRole="button"
          >
            <Text style={styles.cancelRsvpText}>{t('tickets.cancelRsvp.action')}</Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  );

  const renderPaginationDots = () => {
    if (tickets.length <= 1) return null;
    
    return (
      <View style={styles.paginationContainer}>
        {tickets.map((_, index) => (
          <View
            key={index}
            style={[
              styles.dot,
              currentIndex === index && styles.dotActive,
            ]}
          />
        ))}
      </View>
    );
  };

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <StatusBar barStyle="light-content" />

      <SafeAreaView edges={['top', 'bottom']} style={styles.safeArea}>
        {/* A quiet back arrow, then (several tickets only) which one you're
            on. The pass already names the event: no second title (ported
            from Tikra). There was no visible way out before, only the edge
            swipe. */}
        <View style={styles.topBar}>
          <TouchableOpacity
            onPress={() => navigation.goBack()}
            style={styles.backButton}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
          >
            <ArrowLeft size={24} color={colors.white} />
          </TouchableOpacity>
          {tickets.length > 1 ? (
            <Text style={styles.currentTicketIndicator}>
              {t('tickets.ticketSingular')} {currentIndex + 1} {t('common.of')} {tickets.length}
            </Text>
          ) : null}
          <View style={{ width: 40 }} />
        </View>

        {/* Horizontal Pager */}
        <Animated.View
          style={[
            styles.pagerContainer,
            {
              opacity: fadeAnim,
              transform: [{ translateY: slideAnim }],
            },
          ]}
        >
          <FlatList
            ref={flatListRef}
            data={tickets}
            renderItem={renderTicket}
            keyExtractor={(item) => item.id}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
            snapToInterval={SCREEN_WIDTH}
            snapToAlignment="start"
            decelerationRate="fast"
            contentContainerStyle={styles.flatListContent}
          />
        </Animated.View>

        {/* Pagination Dots */}
        {renderPaginationDots()}
      </SafeAreaView>

      {/* QR Code Modal */}
      {selectedTicket && (
        <QRCodeModal
          visible={qrModalVisible}
          onClose={() => setQrModalVisible(false)}
          qrValue={ticketQrValue(selectedTicket)}
          ticketNumber={`${t('tickets.ticketSingular')} #${tickets.indexOf(selectedTicket) + 1}`}
        />
      )}

      {/* Transfer Modal */}
      {ticketToTransfer && (
        <TransferTicketModal
          visible={transferModalVisible}
          onClose={() => setTransferModalVisible(false)}
          ticketId={ticketToTransfer.id}
          eventTitle={event.title}
          transferCount={ticketToTransfer.transfer_count || 0}
          onTransferSuccess={() => {
            setTransferModalVisible(false);
            fetchEventAndTickets();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    height: 44,
  },
  header: {
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  backButton: {
    width: 40,
    height: 40,
    borderRadius: 4,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.12)',
  },
  safeArea: {
    flex: 1,
  },
  eventInfoSection: {
    paddingHorizontal: 24,
    paddingVertical: 4,
    alignItems: 'center',
  },
  eventTitle: {
    fontFamily: font.serif,
    fontSize: 28,
    color: T.white,
    textAlign: 'center',
    marginBottom: 4,
  },
  // The one eyebrow style (ui/Text variant="eyebrow").
  currentTicketIndicator: {
    fontSize: 11,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    color: 'rgba(255, 255, 255, 0.7)',
  },
  pagerContainer: {
    flex: 1,
  },
  flatListContent: {
    flexGrow: 1,
  },
  pageContainer: {
    width: SCREEN_WIDTH,
    height: '100%',
  },
  pageScroll: {
    paddingHorizontal: 16,
    paddingVertical: 16,
    flexGrow: 1,
    justifyContent: 'center',
  },
  cancelRsvp: { alignSelf: 'center', paddingVertical: 14, paddingHorizontal: 20, marginTop: 8 },
  cancelRsvpText: { fontSize: 14, fontWeight: '600', color: T.red },
  paginationContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
  },
  dotActive: {
    width: 24,
    backgroundColor: T.white,
  },
  emptyContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  emptyText: {
    fontSize: 15,
    color: T.white,
  },
});
