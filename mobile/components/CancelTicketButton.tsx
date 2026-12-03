/**
 * "Cancel ticket" on the ticket detail (web parity: components/tickets/
 * CancelTicketAction.tsx; server: lib/tickets/selfCancel.ts). The quote comes
 * first (GET /api/tickets/{id}/cancel): the confirmation states the exact
 * refund, or, when the policy gives nothing back, asks for an explicit
 * "Cancel without a refund". The POST carries the confirmed amount; a deadline
 * that passed meanwhile comes back as a new quote to confirm again.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { XCircle, ChevronRight } from 'lucide-react-native';
import { backendJson } from '../lib/api/backend';
import { useTheme } from '../contexts/ThemeContext';
import { useI18n } from '../contexts/I18nContext';
import { useAppAlert } from './AppAlert';
import { Touchable } from './ui/Touchable';
import { formatCurrency } from '../lib/currency';
import { refundPolicyText } from '../lib/refundPolicyText';
import { radius } from '../theme/tokens';
import { AFTER_ALERT_MS } from '../lib/moderationActions';

type Quote =
  | { ok: true; kind: 'free'; eventStartsAt: string | null }
  | {
      ok: true;
      kind: 'paid';
      percent: number;
      amount: number;
      currency: string;
      /** card: Stripe sends it back; manual: MonCash/NatCash/SogePay, sent by hand by the Tikèm team. */
      rail?: 'card' | 'manual';
      noRefund: boolean;
      policy: unknown;
      eventStartsAt: string | null;
      timezone: string | null;
    }
  | { ok: false; code: string };

interface Props {
  ticketId: string;
  /** The event (for its zone when the quote has none). */
  event: { country?: string | null; city?: string | null; timezone?: string | null } | null;
  /** Reload the ticket once it is cancelled. */
  onCancelled: () => void;
}

export default function CancelTicketButton({ ticketId, event, onCancelled }: Props) {
  const { colors } = useTheme();
  const { t, language } = useI18n();
  const showAlert = useAppAlert();
  const styles = getStyles(colors);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setQuote(await backendJson<Quote>(`/api/tickets/${encodeURIComponent(ticketId)}/cancel`));
    } catch {
      setQuote(null);
    }
  }, [ticketId]);

  useEffect(() => {
    load();
  }, [load]);

  if (!quote || !quote.ok) return null;
  const paid = quote.kind === 'paid' ? quote : null;

  const submit = async (q: Quote) => {
    if (!q.ok) return;
    setBusy(true);
    try {
      const res = await backendJson<{ ok: boolean; outcome: string; amount: number; currency: string | null }>(
        `/api/tickets/${encodeURIComponent(ticketId)}/cancel`,
        { method: 'POST', body: JSON.stringify({ expectedAmount: q.kind === 'paid' ? q.amount : null }) }
      );
      const amount = Number(res.amount) || 0;
      const money = amount > 0 && res.currency ? formatCurrency(amount, res.currency) : '';
      showAlert(
        t('selfCancel.doneTitle'),
        res.outcome === 'review'
          ? t('selfCancel.doneReview', { amount: money })
          : res.outcome === 'queued'
            ? t('selfCancel.doneManual', { amount: money })
            : amount > 0
            ? t('selfCancel.doneRefund', { amount: money })
            : t('selfCancel.done')
      );
      onCancelled();
    } catch (e: any) {
      const fresh = e?.payload?.quote as Quote | undefined;
      if (e?.code === 'quote_changed' && fresh?.ok) {
        setQuote(fresh);
        showAlert(t('selfCancel.title'), t('selfCancel.quoteChanged'), [
          { text: t('selfCancel.keep'), style: 'cancel' },
          // Wait out the closing alert, or the next one never shows (dead-button pattern).
          { text: t('selfCancel.reviewNew'), onPress: () => setTimeout(() => confirm(fresh), AFTER_ALERT_MS) },
        ]);
      } else {
        showAlert(t('common.error'), t('selfCancel.failed'));
      }
    } finally {
      setBusy(false);
    }
  };

  const confirm = (q: Quote) => {
    if (!q.ok) return;
    if (q.kind === 'free') {
      showAlert(t('selfCancel.title'), t('selfCancel.free'), [
        { text: t('selfCancel.keep'), style: 'cancel' },
        { text: t('selfCancel.confirm'), style: 'destructive', onPress: () => submit(q) },
      ]);
      return;
    }
    if (q.noRefund) {
      showAlert(t('selfCancel.title'), t('selfCancel.noRefund'), [
        { text: t('selfCancel.keep'), style: 'cancel' },
        { text: t('selfCancel.confirmNoRefundButton'), style: 'destructive', onPress: () => submit(q) },
      ]);
      return;
    }
    const money = formatCurrency(q.amount, q.currency);
    showAlert(
      t('selfCancel.refundAmount', { amount: money }),
      [
        q.percent >= 100 ? t('selfCancel.priceNote') : t('selfCancel.pricePartNote', { percent: q.percent }),
        q.rail === 'manual' ? t('selfCancel.manualNote') : '',
      ]
        .filter(Boolean)
        .join(' '),
      [
        { text: t('selfCancel.keep'), style: 'cancel' },
        { text: t('selfCancel.confirm'), style: 'destructive', onPress: () => submit(q) },
      ]
    );
  };

  return (
    <View>
      {paid && (
        <Text style={styles.policy}>
          {refundPolicyText(paid.policy, { ...(event || {}), timezone: paid.timezone || event?.timezone, start_datetime: paid.eventStartsAt }, language, t)}
        </Text>
      )}
      <Touchable
        style={styles.button}
        scale={0.98}
        accessibilityRole="button"
        disabled={busy}
        onPress={() => confirm(quote)}
      >
        <View style={styles.icon}>
          <XCircle size={18} color={colors.textSecondary} strokeWidth={1.75} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{busy ? '…' : t('selfCancel.button')}</Text>
        </View>
        <ChevronRight size={18} color={colors.textTertiary} />
      </Touchable>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    policy: { fontSize: 12, lineHeight: 17, color: colors.textSecondary, marginBottom: 8, marginHorizontal: 4 },
    // Same row as its siblings on the ticket page (Request refund, Receipt):
    // a surface fill, a 36pt icon tile, the title, a chevron.
    button: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 16,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
    },
    icon: {
      width: 36,
      height: 36,
      borderRadius: radius.md,
      backgroundColor: colors.surfaceRaised,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
    },
    title: { fontSize: 15, fontWeight: '600', color: colors.text },
  });
