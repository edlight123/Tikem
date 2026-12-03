import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { KeyRound, Shield } from 'lucide-react-native';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  updatePassword,
} from 'firebase/auth';

import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import { auth } from '../../config/firebase';
import { useActiveOrg } from '../../lib/activeOrg';
import { getCategoryLabel } from '../../lib/categories';
import {
  loadOrgDefaults,
  saveOrgDefaults,
  type OrgDefaultOptions,
  type OrgDefaults,
} from '../../lib/api/orgDefaults';
import {
  checkPasswordChange,
  hasPasswordProvider,
  passwordChangeErrorFor,
  type PasswordChangeError,
} from '../../lib/changePassword';
import { radius } from '../../theme/tokens';
import OrganizerScreenHeader from '../../components/organizer/OrganizerScreenHeader';
import SectionHeader from '../../components/SectionHeader';
import SelectField from '../../components/organizer/SelectField';
import WhitePillCTA from '../../components/WhitePillCTA';
import { Skeleton } from '../../components/Skeleton';
import { useAppAlert } from '../../components/AppAlert';
import { ListGroup, ListRow } from '../../components/ui/ListRow';
import { Touchable } from '../../components/ui/Touchable';

/**
 * Organizer settings: the website's Settings > Defaults and Settings >
 * Security (app/organizer/settings/defaults, …/security), same APIs.
 *
 * Event defaults (owner or team admin, manage_settings): country, city, time
 * zone, currency and categories, GET/PUT /api/organizer/settings/defaults for
 * the acting org, with the website form's own choices.
 *
 * Security (anyone, about their own account): change password, run on the
 * client through Firebase Auth exactly as the website does; two-step sign-in
 * is "coming soon" there too.
 */
export default function OrganizerSettingsScreen() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const { t } = useI18n();
  const activeOrg = useActiveOrg();
  const canDefaults = activeOrg.can('manage_settings');

  return (
    <View style={styles.container}>
      <OrganizerScreenHeader title={t('organizerSettings.title')} onBack={() => navigation.goBack()} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView
          contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 32 }}
          keyboardShouldPersistTaps="handled"
        >
          {canDefaults ? <DefaultsSection key={activeOrg.orgId || 'own'} /> : null}
          <SecuritySection />
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

function DefaultsSection() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t } = useI18n();
  const showAlert = useAppAlert();
  const [data, setData] = useState<OrgDefaults | null>(null);
  const [options, setOptions] = useState<OrgDefaultOptions | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const { values, options: opts } = await loadOrgDefaults();
      setData(values);
      setOptions(opts);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    if (!data || saving) return;
    setSaving(true);
    try {
      await saveOrgDefaults(data);
      showAlert(t('organizerSettings.defaults.savedTitle'), t('organizerSettings.defaults.saved'));
    } catch {
      showAlert(t('common.error'), t('organizerSettings.defaults.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const categoryLabel = (c: string) =>
    c === 'Charity' ? t('organizerSettings.defaults.charity') : getCategoryLabel(t, c);

  // SelectField works in labels; map them back to the stored values.
  const country = options?.countries.find((c) => c.code === data?.default_country) || null;
  const zoneLabel = (v: string) => options?.timezones.find((z) => z.value === v)?.label || v;
  const currencyLabel = (v: string) => options?.currencies.find((c) => c.value === v)?.label || v;

  return (
    <View>
      <SectionHeader title={t('organizerSettings.defaults.title')} />
      {!data || !options ? (
        loadFailed ? (
          <ListGroup>
            <ListRow title={t('organizerSettings.defaults.loadFailed')} value={t('organizerSettings.retry')} onPress={load} />
          </ListGroup>
        ) : (
          <View style={{ gap: 12 }}>
            <Skeleton width="100%" height={52} radius={4} />
            <Skeleton width="100%" height={52} radius={4} />
          </View>
        )
      ) : (
        <>
          <View style={{ gap: 12 }}>
            <SelectField
              label={t('organizerSettings.defaults.country')}
              value={country?.name || data.default_country}
              options={options.countries.map((c) => c.name)}
              onSelect={(name) => {
                const next = options.countries.find((c) => c.name === name);
                if (!next) return;
                // A new country clears the city, as on the website.
                setData((prev) =>
                  prev && prev.default_country !== next.code
                    ? { ...prev, default_country: next.code, default_city: '' }
                    : prev,
                );
              }}
            />
            {country && country.cities.length > 0 ? (
              <SelectField
                label={t('organizerSettings.defaults.city')}
                value={data.default_city}
                placeholder={t('organizerSettings.defaults.cityPlaceholder')}
                options={country.cities}
                onSelect={(city) => setData((prev) => (prev ? { ...prev, default_city: city } : prev))}
              />
            ) : null}
            <SelectField
              label={t('organizerSettings.defaults.timezone')}
              value={zoneLabel(data.default_timezone)}
              options={options.timezones.map((z) => z.label)}
              onSelect={(label) => {
                const z = options.timezones.find((x) => x.label === label);
                if (z) setData((prev) => (prev ? { ...prev, default_timezone: z.value } : prev));
              }}
            />
            <SelectField
              label={t('organizerSettings.defaults.currency')}
              value={currencyLabel(data.default_currency)}
              options={options.currencies.map((c) => c.label)}
              onSelect={(label) => {
                const c = options.currencies.find((x) => x.label === label);
                if (c) setData((prev) => (prev ? { ...prev, default_currency: c.value } : prev));
              }}
            />
          </View>

          {options.categories.length > 0 ? (
            <>
              <Text style={styles.label}>{t('organizerSettings.defaults.categories')}</Text>
              <View style={styles.chips}>
                {options.categories.map((c) => {
                  const on = data.default_categories.includes(c);
                  return (
                    <Touchable
                      key={c}
                      style={[styles.chip, on && styles.chipOn]}
                      onPress={() =>
                        setData((prev) =>
                          prev
                            ? {
                                ...prev,
                                default_categories: on
                                  ? prev.default_categories.filter((x) => x !== c)
                                  : [...prev.default_categories, c],
                              }
                            : prev,
                        )
                      }
                      accessibilityRole="button"
                      accessibilityState={{ selected: on }}
                    >
                      <Text style={[styles.chipText, on && styles.chipTextOn]}>{categoryLabel(c)}</Text>
                    </Touchable>
                  );
                })}
              </View>
            </>
          ) : null}

          <WhitePillCTA
            style={{ marginTop: 20 }}
            label={t('organizerSettings.defaults.save')}
            onPress={save}
            loading={saving}
            disabled={saving}
          />
        </>
      )}
    </View>
  );
}

function SecuritySection() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t } = useI18n();
  const user = auth.currentUser;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const errorText = (e: PasswordChangeError) => t(`organizerSettings.security.errors.${e}`);

  const submit = async () => {
    if (busy) return;
    setNotice(null);
    const local = checkPasswordChange(current, next, confirm);
    if (local) {
      setNotice({ ok: false, text: errorText(local) });
      return;
    }
    const u = auth.currentUser;
    if (!u || !u.email) {
      setNotice({ ok: false, text: errorText('signedOut') });
      return;
    }
    setBusy(true);
    try {
      await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, current));
      await updatePassword(u, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      setNotice({ ok: true, text: t('organizerSettings.security.changed') });
    } catch (err: any) {
      setNotice({ ok: false, text: errorText(passwordChangeErrorFor(err?.code)) });
    } finally {
      setBusy(false);
    }
  };

  const sendReset = async () => {
    const email = auth.currentUser?.email;
    if (!email) return;
    setNotice(null);
    try {
      await sendPasswordResetEmail(auth, email);
      setNotice({ ok: true, text: t('organizerSettings.security.resetSent').replace('{email}', email) });
    } catch {
      setNotice({ ok: false, text: errorText('failed') });
    }
  };

  const field = (value: string, onChange: (v: string) => void, placeholder: string, autoComplete: 'current-password' | 'new-password') => (
    <TextInput
      style={styles.input}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={colors.textTertiary}
      secureTextEntry
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete={autoComplete}
      textContentType={autoComplete === 'current-password' ? 'password' : 'newPassword'}
      accessibilityLabel={placeholder}
    />
  );

  return (
    <View style={{ marginTop: 32 }}>
      <SectionHeader title={t('organizerSettings.security.title')} />
      {!user ? (
        <Text style={styles.caption}>{errorText('signedOut')}</Text>
      ) : hasPasswordProvider(user.providerData) ? (
        <View style={styles.card}>
          <View style={styles.cardHead}>
            <KeyRound size={18} color={colors.textSecondary} strokeWidth={1.75} />
            <Text style={styles.cardTitle}>{t('organizerSettings.security.changePassword')}</Text>
          </View>
          {field(current, setCurrent, t('organizerSettings.security.current'), 'current-password')}
          {field(next, setNext, t('organizerSettings.security.new'), 'new-password')}
          {field(confirm, setConfirm, t('organizerSettings.security.confirm'), 'new-password')}
          {notice ? (
            <Text style={[styles.notice, { color: notice.ok ? colors.success : colors.error }]} accessibilityLiveRegion="polite">
              {notice.text}
            </Text>
          ) : null}
          <WhitePillCTA
            style={{ marginTop: 12 }}
            label={t('organizerSettings.security.update')}
            onPress={submit}
            loading={busy}
            disabled={busy}
          />
          <Touchable style={styles.linkBtn} onPress={sendReset} accessibilityRole="button">
            <Text style={styles.linkText}>{t('organizerSettings.security.forgot')}</Text>
          </Touchable>
        </View>
      ) : (
        <Text style={styles.caption}>{t('organizerSettings.security.providerOnly')}</Text>
      )}

      <ListGroup style={{ marginTop: 12 }}>
        <ListRow
          icon={Shield}
          title={t('organizerSettings.security.twoStep')}
          subtitle={t('organizerSettings.security.twoStepSub')}
          value={t('organizerSettings.security.comingSoon')}
          chevron={false}
        />
      </ListGroup>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: colors.background,
    },
    card: {
      backgroundColor: colors.surface,
      borderRadius: radius.md,
      padding: 14,
    },
    cardHead: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 10,
    },
    cardTitle: {
      fontSize: 15,
      fontWeight: '600',
      color: colors.text,
    },
    label: {
      marginTop: 20,
      marginBottom: 8,
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    caption: {
      marginTop: 8,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
    },
    chips: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
    },
    // Fills, no hairlines; the chosen chip is the inverse fill, as on the website.
    chip: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: radius.chip,
      backgroundColor: colors.surface,
    },
    chipOn: {
      backgroundColor: colors.text,
    },
    chipText: {
      fontSize: 13,
      fontWeight: '600',
      color: colors.textSecondary,
    },
    chipTextOn: {
      color: colors.background,
    },
    input: {
      backgroundColor: colors.surfaceRaised,
      borderRadius: radius.md,
      paddingHorizontal: 12,
      paddingVertical: 12,
      fontSize: 15,
      color: colors.text,
      marginTop: 8,
    },
    notice: {
      marginTop: 10,
      fontSize: 13,
      lineHeight: 18,
    },
    linkBtn: {
      alignSelf: 'center',
      paddingVertical: 10,
      marginTop: 4,
    },
    linkText: {
      fontSize: 13,
      color: colors.textSecondary,
      textDecorationLine: 'underline',
    },
  });
