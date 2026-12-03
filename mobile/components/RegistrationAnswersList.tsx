/**
 * A ticket's answers to the organizer's registration questions, each under the
 * question text the person answered (a renamed or deleted question keeps its
 * original wording). Health answers carry a lock. Organizer views and the door.
 */
import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Lock } from 'lucide-react-native';
import { useI18n } from '../contexts/I18nContext';
import { useTheme } from '../contexts/ThemeContext';
import { formatAnswerValue, type StoredAnswer } from '../lib/registrationQuestions';

export default function RegistrationAnswersList({
  answers,
  title,
}: {
  answers: Pick<StoredAnswer, 'label' | 'type' | 'value' | 'sensitive'>[];
  title?: string;
}) {
  const { t } = useI18n();
  const { colors } = useTheme();
  if (!answers.length) return null;
  const yesNo = { yes: t('registrationQuestions.yes'), no: t('registrationQuestions.no') };
  return (
    <View style={styles.wrap}>
      {title ? <Text style={[styles.title, { color: colors.textSecondary }]}>{title}</Text> : null}
      {answers.map((a, i) => (
        <View key={`${a.label}-${i}`} style={styles.item}>
          <View style={styles.labelRow}>
            {a.sensitive ? <Lock size={11} color={colors.textTertiary} /> : null}
            <Text style={[styles.label, { color: colors.textSecondary }]}>{a.label}</Text>
          </View>
          <Text style={[styles.value, { color: colors.text }]} selectable>
            {formatAnswerValue(a, yesNo)}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 8, marginTop: 8 },
  title: { fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  item: {},
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  label: { fontSize: 12 },
  value: { fontSize: 14, fontWeight: '600', marginTop: 1 },
});
