/**
 * The organizer's registration questions at checkout (free claim and card
 * payment), asked BEFORE the claim or the PaymentSheet so Apple Pay / Google
 * Pay are never held up. Order questions once; attendee questions per ticket.
 * Web parity: components/registration-questions/RegistrationQuestionsForm.tsx.
 *
 * `useRegistrationAnswers` owns the answers; `validate()` runs the same check
 * the server runs (lib/registrationQuestions validateRegistrationAnswers) and
 * returns the payload to send as `registrationAnswers`, or null with the
 * problems shown under each field.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Lock } from 'lucide-react-native';
import { useI18n } from '../contexts/I18nContext';
import { useTheme } from '../contexts/ThemeContext';
import {
  normalizeQuestions,
  validateRegistrationAnswers,
  type AnswerError,
  type RegistrationAnswersInput,
  type RegistrationQuestion,
} from '../lib/registrationQuestions';
import { radius } from '../theme/tokens';

const K = 'registrationQuestions';
type Row = Record<string, string | string[]>;

export interface RegistrationAnswersState {
  questions: RegistrationQuestion[];
  slots: number;
  order: Row;
  attendees: Row[];
  errors: AnswerError[];
  setOrder: (id: string, v: string | string[]) => void;
  setAttendee: (i: number, id: string, v: string | string[]) => void;
  /** The payload to send, or null (errors shown) when something is missing. */
  validate: () => RegistrationAnswersInput | null;
}

export function useRegistrationAnswers(rawQuestions: unknown, quantity: number): RegistrationAnswersState {
  const questions = useMemo(() => normalizeQuestions(rawQuestions), [rawQuestions]);
  const hasAttendeeQs = questions.some((q) => q.scope === 'attendee');
  const slots = hasAttendeeQs ? Math.max(1, quantity) : 0;
  const [order, setOrderState] = useState<Row>({});
  const [attendeeRows, setAttendeeRows] = useState<Row[]>([]);
  const [errors, setErrors] = useState<AnswerError[]>([]);
  const attendees = useMemo(
    () => Array.from({ length: slots }, (_, i) => attendeeRows[i] || {}),
    [attendeeRows, slots]
  );

  const setOrder = useCallback((id: string, v: string | string[]) => setOrderState((p) => ({ ...p, [id]: v })), []);
  const setAttendee = useCallback(
    (i: number, id: string, v: string | string[]) =>
      setAttendeeRows((prev) => {
        const next = prev.slice();
        next[i] = { ...(next[i] || {}), [id]: v };
        return next;
      }),
    []
  );
  const validate = useCallback((): RegistrationAnswersInput | null => {
    if (questions.length === 0) return null;
    const payload: RegistrationAnswersInput = { order, attendees };
    const result = validateRegistrationAnswers(questions, payload, slots || quantity);
    if (!result.ok) {
      setErrors(result.errors);
      return null;
    }
    setErrors([]);
    return payload;
  }, [questions, order, attendees, slots, quantity]);

  return { questions, slots, order, attendees, errors, setOrder, setAttendee, validate };
}

export default function RegistrationQuestionsFields({
  state,
  editable = true,
  maxHeight = 340,
}: {
  state: RegistrationAnswersState;
  editable?: boolean;
  maxHeight?: number;
}) {
  const { t } = useI18n();
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { questions, slots, order, attendees, errors, setOrder, setAttendee } = state;
  if (questions.length === 0) return null;
  const orderQs = questions.filter((q) => q.scope === 'order');
  const attendeeQs = questions.filter((q) => q.scope === 'attendee');

  const problemText = (q: RegistrationQuestion, e: AnswerError) => {
    if (e.problem === 'required') return t(`${K}.errRequired`);
    if (e.problem === 'too_long') return t(`${K}.errTooLong`);
    if (q.type === 'phone') return t(`${K}.errPhone`);
    if (q.type === 'email') return t(`${K}.errEmail`);
    if (q.type === 'date') return t(`${K}.errDate`);
    return t(`${K}.errInvalid`);
  };

  const field = (q: RegistrationQuestion, value: string | string[] | undefined, set: (v: string | string[]) => void, slot: number | null) => {
    const err = errors.find((e) => e.questionId === q.id && e.attendeeIndex === slot) || null;
    const str = typeof value === 'string' ? value : '';
    let control: React.ReactNode;
    if (q.type === 'single_choice' || q.type === 'yes_no' || q.type === 'multi_choice') {
      const options =
        q.type === 'yes_no'
          ? [
              { v: 'yes', l: t(`${K}.yes`) },
              { v: 'no', l: t(`${K}.no`) },
            ]
          : (q.options || []).map((o) => ({ v: o, l: o }));
      const list = Array.isArray(value) ? value : [];
      control = (
        <View style={styles.chips}>
          {options.map((o) => {
            const on = q.type === 'multi_choice' ? list.includes(o.v) : str === o.v;
            return (
              <TouchableOpacity
                key={o.v}
                disabled={!editable}
                style={[styles.chip, on && styles.chipOn]}
                onPress={() =>
                  q.type === 'multi_choice'
                    ? set(on ? list.filter((x) => x !== o.v) : [...list, o.v])
                    : set(on && !q.required ? '' : o.v)
                }
                accessibilityRole={q.type === 'multi_choice' ? 'checkbox' : 'radio'}
                accessibilityState={q.type === 'multi_choice' ? { checked: on } : { selected: on }}
              >
                <Text style={[styles.chipText, on && styles.chipTextOn]}>{o.l}</Text>
              </TouchableOpacity>
            );
          })}
        </View>
      );
    } else {
      control = (
        <TextInput
          style={[styles.input, q.type === 'long_text' && styles.inputLong]}
          value={str}
          editable={editable}
          onChangeText={set}
          multiline={q.type === 'long_text'}
          placeholder={q.type === 'date' ? t(`${K}.datePlaceholder`) : undefined}
          placeholderTextColor={colors.textTertiary}
          keyboardType={q.type === 'phone' ? 'phone-pad' : q.type === 'email' ? 'email-address' : q.type === 'date' ? 'numbers-and-punctuation' : 'default'}
          autoCapitalize={q.type === 'email' || q.type === 'date' ? 'none' : 'sentences'}
          autoComplete={q.type === 'phone' ? 'tel' : q.type === 'email' ? 'email' : 'off'}
          accessibilityLabel={q.label}
        />
      );
    }
    return (
      <View key={`${q.id}-${slot ?? 'o'}`} style={styles.field}>
        <View style={styles.labelRow}>
          {q.sensitive ? <Lock size={12} color={colors.textTertiary} /> : null}
          <Text style={styles.label}>{q.label}</Text>
          <Text style={styles.reqText}>{q.required ? t(`${K}.requiredMark`) : t(`${K}.optional`)}</Text>
        </View>
        {q.help ? <Text style={styles.help}>{q.help}</Text> : null}
        {control}
        {err ? (
          <Text style={styles.error} accessibilityLiveRegion="polite">
            {problemText(q, err)}
          </Text>
        ) : null}
      </View>
    );
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>{t(`${K}.formTitle`)}</Text>
      <Text style={styles.help}>{t(`${K}.formSubtitle`)}</Text>
      <ScrollView style={{ maxHeight }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets nestedScrollEnabled>
        {orderQs.length > 0 && (
          <View>
            {slots > 0 ? <Text style={styles.section}>{t(`${K}.forOrder`)}</Text> : null}
            {orderQs.map((q) => field(q, order[q.id], (v) => setOrder(q.id, v), null))}
          </View>
        )}
        {Array.from({ length: slots }, (_, i) => (
          <View key={i} style={styles.attendee}>
            {slots > 1 ? <Text style={styles.section}>{t(`${K}.attendeeN`, { n: i + 1 })}</Text> : null}
            {attendeeQs.map((q) => field(q, attendees[i]?.[q.id], (v) => setAttendee(i, q.id, v), i))}
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    wrap: { marginTop: 12, marginBottom: 12 },
    // The checkout's eyebrow (PaymentModal section titles), not a bold heading.
    title: { fontSize: 12, fontWeight: '600', letterSpacing: 0.7, textTransform: 'uppercase', color: colors.textTertiary },
    section: { fontSize: 13, fontWeight: '600', color: colors.textSecondary, marginTop: 12, marginBottom: 2 },
    attendee: { marginTop: 6 },
    field: { marginTop: 10 },
    labelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    label: { fontSize: 14, fontWeight: '600', color: colors.text, flexShrink: 1 },
    reqText: { fontSize: 12, color: colors.textTertiary },
    help: { fontSize: 12, color: colors.textSecondary, marginTop: 2 },
    input: {
      marginTop: 6,
      minHeight: 44,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      color: colors.text,
      fontSize: 16,
    },
    inputLong: { minHeight: 88, textAlignVertical: 'top' },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
    chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.chip, backgroundColor: colors.surface },
    chipOn: { backgroundColor: colors.text },
    chipText: { fontSize: 14, fontWeight: '600', color: colors.text },
    chipTextOn: { color: colors.background },
    error: { marginTop: 4, fontSize: 12, color: colors.error },
  });
