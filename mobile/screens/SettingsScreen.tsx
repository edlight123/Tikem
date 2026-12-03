import React, { useCallback, useRef, useState } from 'react';
import { Animated, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import Constants from 'expo-constants';
import {
  Accessibility,
  ArrowLeft,
  Bell,
  Camera,
  ExternalLink,
  FileText,
  Instagram,
  LogOut,
  Pencil,
  Phone,
  RotateCcw,
  Shield,
  Trash2,
} from 'lucide-react-native';

import OverlayHeader, { useOverlayHeaderInset } from '../components/OverlayHeader';
import SectionHeader from '../components/SectionHeader';
import DeleteAccountSheet from '../components/DeleteAccountSheet';
import PhoneLinkSheet from '../components/auth/PhoneLinkSheet';
import { useAppAlert } from '../components/AppAlert';
import { ListGroup, ListRow } from '../components/ui/ListRow';
import { Switch } from '../components/ui/Switch';
import { Touchable } from '../components/ui/Touchable';
import { useAuth } from '../contexts/AuthContext';
import { useI18n } from '../contexts/I18nContext';
import { useTheme } from '../contexts/ThemeContext';
import { isDemoMode } from '../config/firebase';
import { colors as T, font, radius } from '../theme/tokens';
import { setSongAutoplay, setTrailerAutoplay, useSongAutoplay, useTrailerAutoplay } from '../lib/songAutoplay';
import { openTikemInstagram } from '../lib/instagram';
import { updateSocialProfile } from '../lib/api/social';
import { usePhoneAuthEnabled } from '../lib/phoneAuth';
import { useActiveOrg } from '../lib/activeOrg';
import { DEFAULT_PRIVACY, type AttendanceVisibility, type ProfileVisibility } from '../types/social';

// The studio that builds Tikèm. EdLight Labs is the technology division of
// EdLight Initiative, not a separate company.
const EDLIGHT_LABS_URL = 'https://www.edlight.org/labs';

/**
 * Profile > gear (owner 2026-12-03, ported from Tikra 2b26914b: "on tikra app
 * for the profile page we moved a lot of options to a gear icon").
 *
 * Every row here used to sit down the Profile tab; each behaves exactly as it
 * did there. Sections, top to bottom: Account, Notifications & sound, Privacy,
 * Accessibility, Language, Legal & about, then sign out and delete account.
 */
export default function SettingsScreen({ navigation, route }: any) {
  const { colors, isDark } = useTheme();
  const styles = getStyles(colors);
  const { t, language, setLanguage } = useI18n();
  const insets = useSafeAreaInsets();
  const showAlert = useAppAlert();
  const { user, userProfile, signOut } = useAuth();
  const activeOrg = useActiveOrg();
  const { height: headerH, onHeight } = useOverlayHeaderInset();
  const scrollY = useRef(new Animated.Value(0)).current;

  const [showDeleteAccount, setShowDeleteAccount] = useState(false);
  // "Add phone number" (WhatsApp code), behind the phone-auth flag; hidden
  // once the account has a verified phone.
  const phoneAuthOn = usePhoneAuthEnabled();
  const [showPhoneLink, setShowPhoneLink] = useState(false);
  const canAddPhone = phoneAuthOn && !isDemoMode && !!user && !user.phoneNumber;

  // Profile passes what it already knows (it also counts an approved ID
  // check); a deep link (tikem://settings) falls back to the role.
  const isOwnOrganizer: boolean =
    route?.params?.organizer ?? (userProfile?.role === 'organizer' || userProfile?.role === 'admin');
  const canUseOrganizerMode = isOwnOrganizer || activeOrg.hasTeamAccess;

  const confirmSignOut = useCallback(() => {
    showAlert(t('profile.signOutTitle'), t('profile.signOutBody'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('profile.signOut'), style: 'destructive', onPress: () => signOut() },
    ]);
  }, [showAlert, signOut, t]);

  return (
    <View style={styles.container}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.background} />
      <OverlayHeader onHeight={onHeight} style={styles.header} scrollY={scrollY}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityRole="button"
          accessibilityLabel={t('common.back')}
        >
          <ArrowLeft size={24} color={colors.text} />
        </TouchableOpacity>
        <Text style={styles.headerTitle} numberOfLines={1} accessibilityRole="header">
          {t('profile.settingsTitle')}
        </Text>
        <View style={styles.backButton} />
      </OverlayHeader>

      <Animated.ScrollView
        contentContainerStyle={[styles.content, { paddingTop: headerH + 4, paddingBottom: insets.bottom + 32 }]}
        onScroll={Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: false })}
        scrollEventThrottle={16}
      >
        {/* Account */}
        <View style={styles.firstBlock}>
          <SectionHeader title={t('settingsScreen.account')} />
          <ListGroup style={styles.listCard}>
            <ListRow
              icon={Pencil}
              title={t('profile.editProfile')}
              onPress={() => navigation.navigate('EditProfile', { organizer: isOwnOrganizer })}
            />
            {canAddPhone ? (
              <ListRow icon={Phone} title={t('auth.phone.link.row')} onPress={() => setShowPhoneLink(true)} />
            ) : null}
          </ListGroup>
        </View>

        {/* Notifications & sound */}
        <View style={styles.block}>
          <SectionHeader title={t('settingsScreen.notificationsSound')} />
          <ListGroup style={styles.listCard}>
            <ListRow
              icon={Bell}
              title={t('notificationSettings.title')}
              onPress={() => navigation.navigate('NotificationSettings', { organizer: canUseOrganizerMode })}
            />
          </ListGroup>
          <SoundRows />
        </View>

        {/* Privacy */}
        <View style={styles.block}>
          <SectionHeader title={t('settingsScreen.privacySafety')} />
          <PrivacyCard />
        </View>

        {/* Accessibility & display: Reduce motion, Bolder text, Higher contrast. */}
        <View style={styles.block}>
          <SectionHeader title={t('settingsScreen.accessibilityDisplay')} />
          <ListGroup style={styles.listCard}>
            <ListRow
              icon={Accessibility}
              title={t('a11y.title')}
              onPress={() => navigation.navigate('AccessibilitySettings')}
            />
          </ListGroup>
        </View>

        {/* Language: Tikèm speaks three, so a segmented row, not a picker. */}
        <View style={styles.block}>
          <SectionHeader title={t('settingsScreen.languageRegion')} />
          <View style={[styles.chipRow, styles.listCard]}>
            {(['en', 'fr', 'ht'] as const).map((lang) => {
              const active = language === lang;
              return (
                <Touchable
                  key={lang}
                  style={[styles.chip, active && styles.chipActive]}
                  onPress={() => setLanguage(lang)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>{lang.toUpperCase()}</Text>
                </Touchable>
              );
            })}
          </View>
        </View>

        {/* Legal & about */}
        <View style={styles.block}>
          <SectionHeader title={t('settingsScreen.legalAbout')} />
          <ListGroup style={styles.listCard}>
            <ListRow
              icon={FileText}
              title={t('profile.terms')}
              onPress={() => navigation.navigate('ContentPage', { slug: 'terms', title: t('profile.terms') })}
            />
            <ListRow
              icon={Shield}
              title={t('profile.privacy')}
              onPress={() => navigation.navigate('ContentPage', { slug: 'privacy', title: t('profile.privacy') })}
            />
            <ListRow
              icon={RotateCcw}
              title={t('profile.refundPolicy')}
              onPress={() => navigation.navigate('ContentPage', { slug: 'refunds', title: t('profile.refundPolicy') })}
            />
            <ListRow icon={Camera} title={t('profile.photoCredits')} onPress={() => navigation.navigate('PhotoCredits')} />
            <ListRow
              icon={Instagram}
              title={t('profile.instagram')}
              onPress={openTikemInstagram}
              trailing={
                <View style={styles.rowLeft}>
                  <Text style={styles.aboutHandle}>@tikem.co</Text>
                  <ExternalLink size={15} color={colors.textTertiary} />
                </View>
              }
            />
          </ListGroup>
        </View>

        {user ? (
          <ListGroup style={styles.signOutCard}>
            <ListRow icon={LogOut} title={t('profile.signOut')} onPress={confirmSignOut} destructive chevron={false} />
          </ListGroup>
        ) : null}

        {/* Account deletion (App Store 5.1.1(v)): findable, never louder than Sign out. */}
        {user && !isDemoMode ? (
          <TouchableOpacity style={styles.deleteAccountRow} onPress={() => setShowDeleteAccount(true)} accessibilityRole="button">
            <Trash2 size={15} color={colors.textTertiary} />
            <Text style={styles.deleteAccountText}>{t('profile.deleteAccount.row')}</Text>
          </TouchableOpacity>
        ) : null}

        {/* Colophon: who builds Tikèm, and which build this is. */}
        <TouchableOpacity
          style={styles.colophon}
          onPress={() => navigation.navigate('InAppWebView', { url: EDLIGHT_LABS_URL, title: 'EdLight Labs' })}
          accessibilityRole="link"
        >
          <Text style={styles.colophonText}>{t('profile.builtBy')}</Text>
          {Constants.expoConfig?.version ? (
            <Text style={styles.colophonMeta}>
              {t('profile.version')} {Constants.expoConfig.version}
            </Text>
          ) : null}
        </TouchableOpacity>
      </Animated.ScrollView>

      <DeleteAccountSheet visible={showDeleteAccount} onClose={() => setShowDeleteAccount(false)} />
      {canAddPhone || showPhoneLink ? <PhoneLinkSheet visible={showPhoneLink} onClose={() => setShowPhoneLink(false)} /> : null}
    </View>
  );
}

/** Device-level sound settings: whether event songs and trailers start on their own. */
function SoundRows() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t } = useI18n();
  const on = useSongAutoplay();
  const trailers = useTrailerAutoplay();
  return (
    <ListGroup style={styles.listCard} inset={16}>
      <ListRow
        title={t('profile.sound.autoplay')}
        trailing={<Switch value={on} onValueChange={setSongAutoplay} accessibilityLabel={t('profile.sound.autoplay')} />}
      />
      <ListRow
        title={t('profile.sound.trailers')}
        trailing={
          <Switch value={trailers} onValueChange={setTrailerAutoplay} accessibilityLabel={t('profile.sound.trailers')} />
        }
      />
    </ListGroup>
  );
}

/**
 * Privacy, edited in place: each choice saves as it is made (optimistic, and
 * put back with an alert if the save fails). These are not part of "Edit
 * profile" because they are decisions, not profile content.
 */
function PrivacyCard() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t } = useI18n();
  const showAlert = useAppAlert();
  const { userProfile, refreshUserProfile } = useAuth();

  const fromProfile = useCallback(
    () => ({
      profile_visibility: (userProfile?.privacy?.profile_visibility || DEFAULT_PRIVACY.profile_visibility) as ProfileVisibility,
      attendance_visibility: (userProfile?.privacy?.attendance_visibility ||
        DEFAULT_PRIVACY.attendance_visibility) as AttendanceVisibility,
      discoverable_by_phone: userProfile?.privacy?.discoverable_by_phone ?? DEFAULT_PRIVACY.discoverable_by_phone,
      discoverable: userProfile?.discoverable !== false,
    }),
    [userProfile?.privacy, userProfile?.discoverable],
  );
  const [state, setState] = useState(fromProfile);
  // Re-seed whenever the screen regains focus (e.g. after the web changed it).
  useFocusEffect(
    useCallback(() => {
      setState(fromProfile());
    }, [fromProfile]),
  );

  const commit = async (patch: Partial<ReturnType<typeof fromProfile>>) => {
    const prev = state;
    const next = { ...state, ...patch };
    setState(next);
    try {
      await updateSocialProfile({
        // The whole privacy object every time: the server replaces it.
        privacy: {
          profile_visibility: next.profile_visibility,
          attendance_visibility: next.attendance_visibility,
          discoverable_by_phone: next.discoverable_by_phone,
        },
        discoverable: next.discoverable,
      });
      refreshUserProfile().catch(() => {});
    } catch {
      setState(prev);
      showAlert(t('profile.saveErrorTitle'), t('profile.saveErrorBody'));
    }
  };

  const segment = <V extends string>(value: V, options: { value: V; label: string }[], onPick: (v: V) => void) => (
    <View style={styles.chipRow}>
      {options.map((o) => {
        const active = value === o.value;
        return (
          <Touchable
            key={o.value}
            style={[styles.chip, styles.chipFlex, active && styles.chipActive]}
            onPress={() => !active && onPick(o.value)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            <Text style={[styles.chipText, active && styles.chipTextActive]}>{o.label}</Text>
          </Touchable>
        );
      })}
    </View>
  );

  const toggle = (label: string, on: boolean, onPress: () => void) => (
    <View style={styles.toggleRow}>
      <Text style={[styles.toggleLabel, { flex: 1 }]}>{label}</Text>
      <Switch value={on} onValueChange={onPress} accessibilityLabel={label} />
    </View>
  );

  return (
    <View style={styles.privacyCard}>
      <Text style={styles.fieldLabel}>{t('profile.social.profileVisibility')}</Text>
      {segment(
        state.profile_visibility,
        [
          { value: 'private' as ProfileVisibility, label: t('profile.social.profilePrivate') },
          { value: 'public' as ProfileVisibility, label: t('profile.social.profilePublic') },
        ],
        (v) => commit({ profile_visibility: v }),
      )}

      <Text style={styles.fieldLabel}>{t('profile.social.attendanceTitle')}</Text>
      {segment(
        state.attendance_visibility,
        [
          { value: 'nobody' as AttendanceVisibility, label: t('profile.social.attNobody') },
          { value: 'friends' as AttendanceVisibility, label: t('profile.social.attFriends') },
          { value: 'everyone' as AttendanceVisibility, label: t('profile.social.attEveryone') },
        ],
        (v) => commit({ attendance_visibility: v }),
      )}

      {toggle(t('profile.social.discoverable'), state.discoverable_by_phone, () =>
        commit({ discoverable_by_phone: !state.discoverable_by_phone }),
      )}
      {toggle(t('profile.social.suggestable'), state.discoverable, () => commit({ discoverable: !state.discoverable }))}
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    container: { flex: 1, backgroundColor: colors.background },
    header: { paddingHorizontal: 8 },
    backButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { flex: 1, textAlign: 'center', fontFamily: font.serif, fontSize: 22, color: colors.text },
    content: { paddingHorizontal: 16 },
    firstBlock: { marginTop: 4 },
    block: { marginTop: 28 },
    listCard: { marginTop: 12 },

    privacyCard: { marginTop: 12, backgroundColor: T.surface, borderRadius: radius.lg, padding: 16, paddingTop: 4 },
    fieldLabel: { marginTop: 12, marginBottom: 8, fontSize: 13, fontWeight: '600', color: colors.text },
    chipRow: { flexDirection: 'row', gap: 8, marginBottom: 4 },
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 10,
      borderRadius: radius.button,
      backgroundColor: T.surfaceRaised,
      alignItems: 'center',
    },
    chipFlex: { flex: 1, paddingHorizontal: 6 },
    // Chosen = the one pure white (POSH ladder), not a teal fill.
    chipActive: { backgroundColor: T.white },
    chipText: { fontSize: 13, fontWeight: '700', color: colors.textSecondary },
    chipTextActive: { color: T.onWhite },
    toggleRow: { marginTop: 18, flexDirection: 'row', alignItems: 'center', gap: 12 },
    toggleLabel: { fontSize: 15, fontWeight: '500', color: colors.text },

    rowLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    aboutHandle: { fontSize: 13, fontWeight: '500', color: colors.textTertiary },
    signOutCard: { marginTop: 32 },
    deleteAccountRow: {
      marginTop: 8,
      marginBottom: 8,
      paddingHorizontal: 16,
      paddingVertical: 14,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    deleteAccountText: { fontSize: 13, fontWeight: '500', color: colors.error, opacity: 0.85 },
    colophon: { alignItems: 'center', paddingTop: 12, paddingBottom: 24, gap: 4 },
    colophonText: { fontSize: 12, fontWeight: '600', letterSpacing: 0.4, color: colors.textSecondary },
    colophonMeta: { fontSize: 12, color: colors.textTertiary },
  });
