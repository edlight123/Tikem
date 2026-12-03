/**
 * "Refunds: full until Dec 11, 11:00 AM EST; none after" in the app's language
 * and the EVENT's time zone (web parity: components/events/RefundPolicyNote).
 */
import { describeRefundPolicy, refundPolicySnapshot } from './refundPolicy';
import { eventTimeZone } from './dates';
import { isHaitiEvent, HAITI_ZONE } from './eventClock';

type Translate = (key: string, params?: Record<string, string | number>) => string;

function startMsOf(v: any): number | null {
  const d = v instanceof Date ? v : v?.toDate ? v.toDate() : v ? new Date(v) : null;
  const ms = d ? d.getTime() : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export function refundPolicyText(
  policy: unknown,
  event: { start_datetime?: any; timezone?: string | null; country?: string | null; city?: string | null },
  language: string,
  t: Translate
): string {
  // A Haiti event without a stored zone still prints on Haiti's clock.
  const set = refundPolicySnapshot(policy);
  // No policy set by the organizer: no refunds through Tikèm (ask the organizer).
  if (!set) return t('refundPolicy.unset');
  const zone = eventTimeZone(event as any) ?? (isHaitiEvent(event as any) ? HAITI_ZONE : undefined);
  return describeRefundPolicy(
    set,
    startMsOf(event?.start_datetime),
    language,
    zone,
    (key, vars) => t(key, vars)
  );
}
