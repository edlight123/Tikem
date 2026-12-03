/**
 * A NAME ON EVERY TICKET: an order of two or more tickets asks who each one is
 * for, so the door list and the organizer's attendee list show each person,
 * not the buyer's name N times (Stephanie, 2026-12-02). The server side is
 * lib/tickets/holder-names.ts on the web: `holderNames: [{ tierId, name }]` on
 * claim-free and create-payment-intent; ticket N takes the next name of its
 * own tier. Older servers ignore the field; older apps simply send none.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import { useI18n } from '../contexts/I18nContext';
import { colors as T, radius, spacing } from '../theme/tokens';

/** At least two words, each with a letter in it ("Amina Diallo", "J. Smith"; not "Amina"). Mirrors lib/guest/full-name-rules. */
export function isFullName(raw: unknown): boolean {
  const parts = String(raw ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  return parts.length >= 2 && parts.every((p) => /\p{L}/u.test(p));
}


export const HOLDER_NAME_MAX = 80;

export interface HolderNameLine {
  /** '' for a single-tier order (the server resolves the tier itself). */
  tierId: string;
  name: string;
}

export interface TicketSlot {
  tierId: string;
  tierName: string;
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, HOLDER_NAME_MAX);

/** One slot per ticket, in order. Without lines, `qty` untiered slots. */
export function ticketSlotsFor(
  lines: { tierId: string; quantity: number; tierName?: string }[] | null | undefined,
  qty: number,
  tierNameOf?: (tierId: string) => string
): TicketSlot[] {
  if (lines && lines.length > 1) {
    return lines.flatMap((l) =>
      Array.from({ length: Math.max(0, l.quantity) }, () => ({
        tierId: l.tierId,
        tierName: l.tierName || tierNameOf?.(l.tierId) || '',
      }))
    );
  }
  const only = lines && lines.length === 1 ? lines[0] : null;
  const name = only ? only.tierName || tierNameOf?.(only.tierId) || '' : '';
  return Array.from({ length: Math.max(0, qty) }, () => ({ tierId: '', tierName: name }));
}

/**
 * The names for an order's tickets. `needed` is false for a single ticket (the
 * buyer is the holder); validate() shows the errors and returns the payload, or
 * null when a name is missing.
 */
export function useTicketNames(slots: TicketSlot[], buyerName: string | null | undefined, enabled = true) {
  const needed = enabled && slots.length >= 2;
  const [names, setNames] = useState<string[]>([]);
  const [showErrors, setShowErrors] = useState(false);
  const count = slots.length;
  // Keep what was typed when the quantity changes; ticket 1 starts as the buyer.
  useEffect(() => {
    setNames((prev) =>
      Array.from({ length: count }, (_, i) => (prev[i] !== undefined ? prev[i] : i === 0 ? clean(buyerName || '') : ''))
    );
  }, [count, buyerName]);
  const reset = () => {
    setNames(Array.from({ length: count }, (_, i) => (i === 0 ? clean(buyerName || '') : '')));
    setShowErrors(false);
  };
  const validate = (): HolderNameLine[] | null => {
    if (!needed) return [];
    const ok = slots.every((_, i) => isFullName(names[i] || ''));
    setShowErrors(!ok);
    if (!ok) return null;
    return slots.map((s, i) => ({ tierId: s.tierId, name: clean(names[i] || '') }));
  };
  return useMemo(
    () => ({ needed, names, setNames, showErrors, validate, reset, slots }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [needed, names, showErrors, slots]
  );
}

export function TicketNameFields({
  state,
  editable = true,
}: {
  state: ReturnType<typeof useTicketNames>;
  editable?: boolean;
}) {
  const { t } = useI18n();
  if (!state.needed) return null;
  return (
    <View style={styles.section}>
      {/* Checkout's own eyebrow (PaymentModal "Payment method"), no explainer line. */}
      <Text style={styles.title}>{t('ticketNames.title')}</Text>
      {state.slots.map((slot, i) => {
        const value = state.names[i] || '';
        const bad = state.showErrors && !isFullName(value);
        return (
          <View key={i} style={styles.group}>
            <Text style={styles.label}>
              {t('ticketNames.label').replace('{n}', String(i + 1))}
              {slot.tierName ? ` · ${slot.tierName}` : ''}
            </Text>
            <TextInput
              style={[styles.input, bad && styles.inputBad]}
              value={value}
              onChangeText={(text) => state.setNames((prev) => prev.map((v, j) => (j === i ? text : v)))}
              placeholder={t('ticketNames.placeholder')}
              placeholderTextColor={T.textTertiary}
              selectionColor={T.teal}
              maxLength={HOLDER_NAME_MAX}
              autoCapitalize="words"
              autoCorrect={false}
              editable={editable}
              textContentType={i === 0 ? 'name' : 'none'}
              autoComplete={i === 0 ? 'name' : 'off'}
              accessibilityLabel={t('ticketNames.label').replace('{n}', String(i + 1))}
            />
            {bad && <Text style={styles.error}>{t('ticketNames.required')}</Text>}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  section: {
    marginTop: spacing.lg,
  },
  title: {
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
    color: T.textTertiary,
    marginBottom: spacing.md,
  },
  group: {
    marginBottom: spacing.md,
  },
  label: {
    fontSize: 13,
    color: T.textSecondary,
    marginBottom: spacing.sm,
  },
  input: {
    backgroundColor: T.surface,
    borderRadius: radius.sm,
    minHeight: 44,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: 15,
    color: T.textPrimary,
  },
  // The error line under the field carries the state; the field itself
  // only warms to a red-tinted fill (no hairline ring, no ported light-theme red).
  inputBad: {
    backgroundColor: T.redMuted,
  },
  error: {
    marginTop: 4,
    fontSize: 12,
    color: T.red,
  },
});
