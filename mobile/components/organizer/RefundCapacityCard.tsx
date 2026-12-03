/**
 * The composer's refund policy and event-wide capacity (web parity:
 * components/organizer/RefundCapacityFields.tsx). The rule is
 * mobile/lib/refundPolicy.ts and mobile/lib/capacityTotal.ts, byte-for-byte
 * mirrors of the web's; firestore.rules applies the same one.
 */
import React from 'react';
import { View, Text, StyleSheet, TextInput, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import { radius } from '../../theme/tokens';
import {
  MAX_PARTIAL_WINDOWS,
  policyFromDraft,
  type RefundCutoffChoice,
  type RefundPolicyDraft,
  type RefundUnit,
} from '../../lib/refundPolicy';
import { validateCapacityTotal } from '../../lib/capacityTotal';

interface Props {
  showPolicy: boolean;
  draft: RefundPolicyDraft;
  onDraftChange: (d: RefundPolicyDraft) => void;
  capacity: string;
  onCapacityChange: (v: string) => void;
  ticketsSold: number;
}

export default function RefundCapacityCard({ showPolicy, draft, onDraftChange, capacity, onCapacityChange, ticketsSold }: Props) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = getStyles(colors);
  const policy = policyFromDraft(draft);
  const cap = validateCapacityTotal(capacity, ticketsSold);

  const choices: Array<[RefundCutoffChoice, string]> = [
    ['24', t('refundPolicy.editor.h24')],
    ['48', t('refundPolicy.editor.h48')],
    ['168', t('refundPolicy.editor.d7')],
    ['custom', t('refundPolicy.editor.custom')],
    ['none', t('refundPolicy.none')],
  ];
  const digits = (v: string, max: number) => v.replace(/[^0-9]/g, '').slice(0, max);
  const setPartial = (i: number, patch: Partial<RefundPolicyDraft['partial'][number]>) =>
    onDraftChange({ ...draft, partial: draft.partial.map((w, j) => (j === i ? { ...w, ...patch } : w)) });

  const unitToggle = (value: RefundUnit, onChange: (u: RefundUnit) => void) => (
    <TouchableOpacity
      style={styles.unit}
      onPress={() => onChange(value === 'hours' ? 'days' : 'hours')}
      accessibilityRole="button"
      accessibilityLabel={t('refundPolicy.editor.unit')}
    >
      <Text style={styles.unitText}>{value === 'hours' ? t('refundPolicy.editor.hours') : t('refundPolicy.editor.days')}</Text>
      <Ionicons name="swap-horizontal" size={14} color={colors.textSecondary} />
    </TouchableOpacity>
  );

  return (
    <View>
      {showPolicy && (
        <View style={styles.card}>
          <Text style={styles.title}>{t('refundPolicy.editor.title')}</Text>
          <Text style={styles.label}>{t('refundPolicy.editor.cutoff')}</Text>
          <View style={styles.chips} accessibilityRole="radiogroup">
            {choices.map(([value, label]) => {
              const on = draft.choice === value;
              return (
                <TouchableOpacity
                  key={value}
                  style={[styles.chip, on && styles.chipOn]}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  onPress={() =>
                    onDraftChange({
                      ...draft,
                      choice: value,
                      partial: value === 'none' ? [] : draft.partial,
                      customAmount: value === 'custom' && !draft.customAmount ? '3' : draft.customAmount,
                    })
                  }
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {draft.choice === 'custom' && (
            <View style={styles.row}>
              <TextInput
                style={[styles.input, { width: 72 }]}
                keyboardType="number-pad"
                value={draft.customAmount}
                onChangeText={(v) => onDraftChange({ ...draft, customAmount: digits(v, 4) })}
                accessibilityLabel={t('refundPolicy.editor.customAmount')}
              />
              {unitToggle(draft.customUnit, (u) => onDraftChange({ ...draft, customUnit: u }))}
              <Text style={styles.rowText}>{t('refundPolicy.editor.before')}</Text>
            </View>
          )}

          {draft.choice !== 'none' &&
            draft.partial.map((w, i) => (
              <View key={i} style={styles.row}>
                <Text style={styles.rowText}>{t('refundPolicy.editor.then')}</Text>
                <TextInput
                  style={[styles.input, { width: 56 }]}
                  keyboardType="number-pad"
                  value={w.percent}
                  onChangeText={(v) => setPartial(i, { percent: digits(v, 2) })}
                  accessibilityLabel={t('refundPolicy.editor.percent')}
                />
                <Text style={styles.rowText}>{t('refundPolicy.editor.percentUntil')}</Text>
                <TextInput
                  style={[styles.input, { width: 64 }]}
                  keyboardType="number-pad"
                  value={w.amount}
                  onChangeText={(v) => setPartial(i, { amount: digits(v, 4) })}
                  accessibilityLabel={t('refundPolicy.editor.windowAmount')}
                />
                {unitToggle(w.unit, (u) => setPartial(i, { unit: u }))}
                <TouchableOpacity
                  style={styles.remove}
                  onPress={() => onDraftChange({ ...draft, partial: draft.partial.filter((_, j) => j !== i) })}
                  accessibilityRole="button"
                  accessibilityLabel={t('refundPolicy.editor.remove')}
                >
                  <Ionicons name="close" size={18} color={colors.textSecondary} />
                </TouchableOpacity>
              </View>
            ))}

          {draft.choice !== 'none' && draft.partial.length < MAX_PARTIAL_WINDOWS && (
            <TouchableOpacity
              style={styles.add}
              onPress={() =>
                onDraftChange({
                  ...draft,
                  partial: [
                    ...draft.partial,
                    draft.partial.length === 0
                      ? { amount: '24', unit: 'hours', percent: '50' }
                      : { amount: '2', unit: 'hours', percent: '25' },
                  ],
                })
              }
            >
              <Ionicons name="add" size={18} color={colors.text} />
              <Text style={styles.addText}>{t('refundPolicy.editor.addPartial')}</Text>
            </TouchableOpacity>
          )}

          {!policy.ok && (
            <Text style={styles.error} accessibilityRole="alert">
              {policy.error === 'percent'
                ? t('refundPolicy.editor.errorPercent')
                : policy.error === 'order'
                  ? t('refundPolicy.editor.errorOrder')
                  : t('refundPolicy.editor.errorHours')}
            </Text>
          )}
        </View>
      )}

      <View style={styles.card}>
        <Text style={styles.title}>{t('capacityTotal.label')}</Text>
        <TextInput
          style={[styles.input, { width: 140, marginTop: 10 }]}
          keyboardType="number-pad"
          placeholder={t('capacityTotal.placeholder')}
          placeholderTextColor={colors.textTertiary}
          value={capacity}
          onChangeText={(v) => onCapacityChange(digits(v, 7))}
          accessibilityLabel={t('capacityTotal.label')}
        />
        {!cap.ok && (
          <Text style={styles.error} accessibilityRole="alert">
            {cap.error === 'below_sold'
              ? t('capacityTotal.belowSold', { min: cap.min ?? 0 })
              : cap.error === 'too_big'
                ? t('capacityTotal.tooBig')
                : t('capacityTotal.notWhole')}
          </Text>
        )}
      </View>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    // Sits on the page like the composer's other setting rows (forms are not
    // boxed in a surface card); a hairline divider like settingRow.
    card: {
      paddingVertical: 16,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.border,
    },
    title: { fontSize: 16, fontWeight: '600', color: colors.text },
    hint: { fontSize: 13, lineHeight: 18, color: colors.textSecondary, marginTop: 4 },
    label: { fontSize: 12, fontWeight: '600', color: colors.textSecondary, marginTop: 12 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
    chip: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: 14,
      borderRadius: radius.chip,
      backgroundColor: colors.surface,
    },
    // The chosen chip is the inverse fill (white on black), as on the website.
    chipOn: { backgroundColor: colors.text },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
    chipTextOn: { color: colors.background },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 10 },
    rowText: { fontSize: 14, color: colors.textSecondary },
    input: {
      minHeight: 44,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      paddingHorizontal: 10,
      fontSize: 15,
      color: colors.text,
    },
    unit: {
      minHeight: 44,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
    },
    unitText: { fontSize: 14, color: colors.text },
    remove: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
    add: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: 8 },
    addText: { fontSize: 14, fontWeight: '600', color: colors.text },
    error: { fontSize: 12, fontWeight: '600', color: colors.error, marginTop: 10 },
    note: { fontSize: 12, lineHeight: 17, color: colors.textTertiary, marginTop: 12 },
  });
