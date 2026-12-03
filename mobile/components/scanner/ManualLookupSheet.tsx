import React, { useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  Modal,
  FlatList,
  TextInput,
  KeyboardAvoidingView,
  Animated,
} from 'react-native';
import { useSwipeToClose } from '../../hooks/useSwipeToClose';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Search, X, ScanSearch, CloudOff } from 'lucide-react-native';
import { colors, font, radius, spacing } from '../../theme/tokens';
import { useI18n } from '../../contexts/I18nContext';
import SectionHeader from '../SectionHeader';

import { Touchable } from '../ui/Touchable';
export interface DoorGuest {
  ticketId: string;
  name: string;
  /** Held in memory only — never written to the on-device manifest. */
  email: string;
  tier: string;
  checkedIn: boolean;
  /** False for refunded / cancelled / pending tickets. */
  live: boolean;
}

interface ManualLookupSheetProps {
  visible: boolean;
  onClose: () => void;
  guests: DoorGuest[];
  /** True when the guest list could not be loaded (offline with no cache, or
      no attendee-list permission). Code entry still works. */
  listUnavailable?: boolean;
  /** Door-only staff: the list is the server's door list (name, tier, code; no email). */
  doorOnly?: boolean;
  /** Runs the SAME validation + check-in path as a camera scan. */
  onSelect: (ticketId: string) => void;
}

const CODE_PATTERN = /^[a-zA-Z0-9_-]{6,}$/;

/**
 * Manual lookup — mirrors the web's components/scan/ManualLookupSheet: search
 * the event's guest list by name, email or ticket code and hand the chosen
 * ticket to the scanner, which validates and checks it in exactly as if its QR
 * had been read (recorded as check_in_method 'manual').
 */
export default function ManualLookupSheet({
  visible,
  onClose,
  guests,
  listUnavailable,
  doorOnly,
  onSelect,
}: ManualLookupSheetProps) {
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const swipe = useSwipeToClose(onClose, visible);

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();

  const results = useMemo(() => {
    const list = needle
      ? guests.filter(
          (g) =>
            g.name.toLowerCase().includes(needle) ||
            g.email.toLowerCase().includes(needle) ||
            g.ticketId.toLowerCase().includes(needle),
        )
      : guests;
    // Still-to-arrive guests first (that is who the door is looking for),
    // then guests already in, then cancelled/refunded tickets at the very
    // bottom: they stay findable, so staff can see why a code is refused,
    // but never mixed in with real guests.
    const rank = (g: DoorGuest) => (!g.live ? 2 : g.checkedIn ? 1 : 0);
    return [...list].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [guests, needle]);

  // A typed code that is not an exact id on the list can still be checked:
  // the scanner reads the ticket itself, so a guest missing from a stale list
  // is not turned away.
  const offerCode =
    CODE_PATTERN.test(trimmed) && !guests.some((g) => g.ticketId === trimmed);

  const pick = (ticketId: string) => {
    onClose();
    onSelect(ticketId);
  };

  // Guests on the list = valid tickets; cancelled ones are not guests.
  const liveCount = useMemo(() => guests.filter((g) => g.live).length, [guests]);

  const subtitle = listUnavailable
    ? t('doorScanner.lookup.listUnavailable')
    : doorOnly
      ? t('doorScanner.door.lookupSubtitle').replace('{count}', String(liveCount))
      : t('doorScanner.lookup.guestCount').replace('{count}', String(liveCount));

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.overlay}
        behavior="padding"
      >
        <Touchable
          style={styles.backdrop}
          onPress={onClose}
          scale={false}
          haptic={false}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        />
        <Animated.View style={[styles.sheet, swipe.sheetStyle, { paddingBottom: insets.bottom + spacing.sm }]}>
          <View {...swipe.panHandlers}>
          <View style={styles.grabber} />

          <View style={styles.headerRow}>
            <View style={styles.headerTitle}>
              <SectionHeader
                title={t('doorScanner.lookup.title')}
                subtitle={subtitle}
                subtitleLines={2}
              />
            </View>
            <Touchable
              onPress={onClose}
              style={styles.closeBtn}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={t('common.close')}
            >
              <X size={20} color={colors.textPrimary} />
            </Touchable>
          </View>
          </View>

          <View style={styles.searchField}>
            <Search size={18} color={colors.textSecondary} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={t(doorOnly ? 'doorScanner.door.placeholder' : 'doorScanner.lookup.placeholder')}
              placeholderTextColor={colors.textTertiary}
              style={styles.searchInput}
              autoFocus
              autoCorrect={false}
              autoCapitalize="none"
              returnKeyType="search"
              selectionColor={colors.accent}
              onSubmitEditing={() => {
                if (results.length === 1) pick(results[0].ticketId);
                else if (offerCode) pick(trimmed);
              }}
            />
            {query.length > 0 && (
              <Touchable
                onPress={() => setQuery('')}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('a11y.clearSearch')}
              >
                <X size={16} color={colors.textSecondary} />
              </Touchable>
            )}
          </View>

          <FlatList keyboardDismissMode="on-drag"
            data={results}
            keyExtractor={(g) => g.ticketId}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.listContent}
            ListHeaderComponent={
              offerCode ? (
                <Touchable
                  style={[styles.row, styles.codeRow]}
                  onPress={() => pick(trimmed)}
                  accessibilityRole="button"
                >
                  <ScanSearch size={20} color={colors.textPrimary} />
                  <View style={styles.rowText}>
                    <Text style={styles.rowName}>{t('doorScanner.lookup.checkCode')}</Text>
                    <Text style={styles.code} numberOfLines={1}>
                      {trimmed}
                    </Text>
                  </View>
                </Touchable>
              ) : null
            }
            ListEmptyComponent={
              offerCode ? null : (
                <View style={styles.empty}>
                  {listUnavailable ? (
                    <CloudOff size={28} color={colors.textTertiary} />
                  ) : (
                    <Search size={28} color={colors.textTertiary} />
                  )}
                  <Text style={styles.emptyText}>
                    {listUnavailable
                      ? t('doorScanner.lookup.listUnavailableHint')
                      : t('doorScanner.lookup.noResults')}
                  </Text>
                </View>
              )
            }
            renderItem={({ item }) => (
              <Touchable
                style={styles.row}
                onPress={() => pick(item.ticketId)}
                accessibilityRole="button"
                accessibilityLabel={item.name}
              >
                {/* Two quiet lines (owner, 2026-12-02: the stacked cards were
                    too tall): the name, then type · code · email. */}
                <View style={styles.rowText}>
                  <Text style={[styles.rowName, !item.live && styles.rowNameMuted]} numberOfLines={1}>
                    {item.name || t('common.attendee')}
                  </Text>
                  <Text style={styles.rowMeta} numberOfLines={1}>
                    {[item.tier, item.ticketId.slice(0, 10).toUpperCase(), item.email].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                {!item.live ? (
                  <View style={styles.state}>
                    <View style={[styles.dot, { backgroundColor: colors.red }]} />
                    <Text style={[styles.stateText, { color: colors.red }]}>{t('organizerAttendees.status.notValid')}</Text>
                  </View>
                ) : item.checkedIn ? (
                  <View style={styles.state}>
                    <View style={[styles.dot, { backgroundColor: colors.emerald }]} />
                    <Text style={styles.stateText}>{t('organizerAttendees.status.checkedIn')}</Text>
                  </View>
                ) : null}
              </Touchable>
            )}
          />
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    height: '85%',
    paddingTop: spacing.sm,
  },
  grabber: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceRaised,
    marginBottom: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: spacing.lg,
    gap: spacing.md,
  },
  headerTitle: {
    flex: 1,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // A filled field, not a hairline box (POSH "fill, not a hairline").
  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.md,
    paddingHorizontal: 14,
    height: 50,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceRaised,
  },
  searchInput: {
    flex: 1,
    color: colors.textPrimary,
    // 16pt floor so iOS doesn't zoom on focus.
    fontSize: 15,
    paddingVertical: 0,
  },
  listContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.xl,
  },
  // A plain list row with a hairline divider (the theme's), not a filled card per guest.
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  codeRow: {
    marginBottom: spacing.xs,
  },
  rowNameMuted: {
    color: colors.textSecondary,
    textDecorationLine: 'line-through',
  },
  state: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  stateText: {
    fontSize: 12,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  rowText: {
    flex: 1,
    minWidth: 0,
  },
  rowName: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  rowMeta: {
    marginTop: 2,
    fontSize: 12,
    color: colors.textSecondary,
  },
  code: {
    marginTop: 4,
    fontFamily: font.mono,
    fontSize: 11,
    letterSpacing: 0.6,
    color: colors.textTertiary,
  },
  empty: {
    alignItems: 'center',
    paddingTop: 48,
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  emptyText: {
    fontSize: 15,
    lineHeight: 20,
    textAlign: 'center',
    color: colors.textSecondary,
  },
});
