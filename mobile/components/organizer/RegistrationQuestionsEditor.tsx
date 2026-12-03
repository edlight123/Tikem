/**
 * RegistrationQuestionsEditor — the create/edit flow's "Registration questions"
 * section: what to ask people when they register (an emergency contact, past
 * experience, dietary needs, medical notes). Web parity with
 * components/registration-questions/RegistrationQuestionsEditor.tsx.
 *
 * Compact cards; tapping one opens a FormSheet that edits a COPY (closing
 * discards, Done saves). Presets add ready-made questions in one tap. Up/down
 * arrows reorder. The parent saves the list on the event as
 * `registration_questions` (lib/registrationQuestions normalizeQuestions).
 */
import React, { useState } from 'react';
import { StyleSheet, Switch, Text, TouchableOpacity, View } from 'react-native';
import { ArrowDown, ArrowUp, ChevronRight, ClipboardList, Lock, Plus, X } from 'lucide-react-native';
import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import {
  MAX_REGISTRATION_QUESTIONS,
  PRESET_KEYS,
  QUESTION_HELP_MAX,
  QUESTION_LABEL_MAX,
  QUESTION_OPTION_MAX,
  QUESTION_OPTIONS_MAX,
  QUESTION_TYPES,
  isChoiceType,
  looksSensitive,
  newQuestionId,
  presetQuestions,
  questionProblem,
  type PresetCopy,
  type PresetKey,
  type QuestionType,
  type RegistrationQuestion,
} from '../../lib/registrationQuestions';
import FormSheet, { SheetInput, SheetLabel } from './FormSheet';
import WhitePillCTA from '../WhitePillCTA';
import { radius } from '../../theme/tokens';

const K = 'registrationQuestions';

interface Props {
  value: RegistrationQuestion[];
  onChange: (next: RegistrationQuestion[]) => void;
  /** Tickets are out already: changes only apply to new registrations. */
  hasRegistrations?: boolean;
}

export default function RegistrationQuestionsEditor({ value, onChange, hasRegistrations = false }: Props) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const styles = getStyles(colors);
  const [draft, setDraft] = useState<RegistrationQuestion | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [showProblem, setShowProblem] = useState(false);
  const [optionText, setOptionText] = useState('');
  const full = value.length >= MAX_REGISTRATION_QUESTIONS;

  const copy: PresetCopy = {
    emergencyName: t(`${K}.presetEmergencyName`),
    emergencyPhone: t(`${K}.presetEmergencyPhone`),
    experience: t(`${K}.preset_experience`),
    experienceOptions: [t(`${K}.presetExperience1`), t(`${K}.presetExperience2`), t(`${K}.presetExperience3`)],
    dietary: t(`${K}.preset_dietary`),
    dietaryHelp: t(`${K}.presetDietaryHelp`),
    medical: t(`${K}.preset_medical`),
    medicalHelp: t(`${K}.presetMedicalHelp`),
  };

  const patch = (p: Partial<RegistrationQuestion>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const typeLabel = (type: QuestionType) => t(`${K}.type_${type}`);
  const scopeLabel = (q: RegistrationQuestion) => (q.scope === 'attendee' ? t(`${K}.scope_attendee`) : t(`${K}.scope_order`));

  const openNew = () => {
    if (full) return;
    setIsNew(true);
    setShowProblem(false);
    setOptionText('');
    setDraft({ id: newQuestionId(), type: 'short_text', label: '', help: null, required: false, scope: 'order' });
  };
  const openEdit = (q: RegistrationQuestion) => {
    setIsNew(false);
    setShowProblem(false);
    setOptionText('');
    setDraft({ ...q, options: q.options ? [...q.options] : undefined });
  };
  const save = () => {
    if (!draft) return;
    if (questionProblem(draft)) {
      setShowProblem(true);
      return;
    }
    const clean: RegistrationQuestion = {
      ...draft,
      label: draft.label.trim(),
      help: (draft.help || '').trim() || null,
      options: isChoiceType(draft.type) ? draft.options || [] : undefined,
    };
    onChange(isNew ? [...value, clean] : value.map((q) => (q.id === clean.id ? clean : q)));
    setDraft(null);
  };
  const remove = () => {
    if (!draft) return;
    onChange(value.filter((q) => q.id !== draft.id));
    setDraft(null);
  };
  const move = (index: number, delta: number) => {
    const to = index + delta;
    if (to < 0 || to >= value.length) return;
    const next = value.slice();
    const [item] = next.splice(index, 1);
    next.splice(to, 0, item);
    onChange(next);
  };
  const addPreset = (key: PresetKey) => {
    const room = MAX_REGISTRATION_QUESTIONS - value.length;
    const qs = presetQuestions(key, copy).slice(0, Math.max(0, room));
    if (qs.length) onChange([...value, ...qs]);
  };
  const addOption = () => {
    if (!draft) return;
    const next = optionText.trim().slice(0, QUESTION_OPTION_MAX);
    const list = draft.options || [];
    if (!next || list.length >= QUESTION_OPTIONS_MAX) return;
    if (!list.some((o) => o.toLowerCase() === next.toLowerCase())) patch({ options: [...list, next] });
    setOptionText('');
  };

  const problem = draft && showProblem ? questionProblem(draft) : null;

  return (
    <View>
      <View style={styles.headerRow}>
        <ClipboardList size={16} color={colors.textSecondary} />
        <Text style={styles.title}>{t(`${K}.title`)}</Text>
      </View>
      <Text style={styles.info}>{t(`${K}.info`)}</Text>
      {hasRegistrations && value.length > 0 ? <Text style={styles.hint}>{t(`${K}.afterSalesNote`)}</Text> : null}

      {value.map((q, index) => (
        <View key={q.id} style={styles.card}>
          <TouchableOpacity
            style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}
            onPress={() => openEdit(q)}
            accessibilityRole="button"
            accessibilityLabel={q.label}
          >
            <View style={{ flex: 1 }}>
              <Text style={styles.cardName} numberOfLines={1}>
                {q.label}
              </Text>
              <Text style={styles.cardMeta} numberOfLines={1}>
                {[typeLabel(q.type), scopeLabel(q), q.required ? t(`${K}.required`) : null].filter(Boolean).join('  ·  ')}
              </Text>
            </View>
            {q.sensitive ? <Lock size={14} color={colors.textTertiary} /> : null}
            <ChevronRight size={18} color={colors.textTertiary} />
          </TouchableOpacity>
          <View style={styles.reorder}>
            <TouchableOpacity
              onPress={() => move(index, -1)}
              disabled={index === 0}
              accessibilityRole="button"
              accessibilityLabel={t(`${K}.moveUp`)}
              hitSlop={6}
              style={{ opacity: index === 0 ? 0.3 : 1 }}
            >
              <ArrowUp size={16} color={colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => move(index, 1)}
              disabled={index === value.length - 1}
              accessibilityRole="button"
              accessibilityLabel={t(`${K}.moveDown`)}
              hitSlop={6}
              style={{ opacity: index === value.length - 1 ? 0.3 : 1 }}
            >
              <ArrowDown size={16} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>
        </View>
      ))}

      {value.length === 0 ? <Text style={styles.hint}>{t(`${K}.empty`)}</Text> : null}

      <TouchableOpacity style={[styles.addRow, full && { opacity: 0.4 }]} onPress={openNew} disabled={full} accessibilityRole="button">
        <Plus size={18} color={colors.text} />
        <Text style={styles.addText}>{t(`${K}.add`)}</Text>
      </TouchableOpacity>
      <View style={styles.chips}>
        {PRESET_KEYS.map((key) => (
          <TouchableOpacity
            key={key}
            style={[styles.presetChip, full && { opacity: 0.4 }]}
            onPress={() => addPreset(key)}
            disabled={full}
            accessibilityRole="button"
          >
            <Plus size={14} color={colors.text} />
            <Text style={styles.presetText}>{t(`${K}.preset_${key}`)}</Text>
          </TouchableOpacity>
        ))}
      </View>
      {full ? <Text style={styles.hint}>{t(`${K}.limit`, { count: MAX_REGISTRATION_QUESTIONS })}</Text> : null}

      <FormSheet
        visible={draft !== null}
        title={t(`${K}.question`)}
        onClose={() => setDraft(null)}
        closeLabel={t('a11y.close')}
        footer={
          <View style={{ gap: 12 }}>
            {problem ? (
              <Text style={styles.problem}>{problem === 'label' ? t(`${K}.problem_label`) : t(`${K}.problem_options`)}</Text>
            ) : null}
            <WhitePillCTA label={t(`${K}.done`)} onPress={save} />
            {!isNew && (
              <TouchableOpacity onPress={remove} style={styles.removeLink} accessibilityRole="button">
                <Text style={styles.removeText}>{t(`${K}.remove`)}</Text>
              </TouchableOpacity>
            )}
          </View>
        }
      >
        {draft && (
          <View style={{ gap: 4 }}>
            <SheetLabel>{t(`${K}.question`)}</SheetLabel>
            <SheetInput
              value={draft.label}
              onChangeText={(label) =>
                patch({
                  label: label.slice(0, QUESTION_LABEL_MAX),
                  // Health wording turns the privacy flag on (it can be turned off).
                  ...(!draft.sensitive && looksSensitive(label, draft.help) ? { sensitive: true } : {}),
                })
              }
              placeholder={t(`${K}.questionPlaceholder`)}
              maxLength={QUESTION_LABEL_MAX}
            />
            <SheetLabel>{t(`${K}.help`)}</SheetLabel>
            <SheetInput value={draft.help || ''} onChangeText={(help) => patch({ help })} maxLength={QUESTION_HELP_MAX} />

            <SheetLabel>{t(`${K}.type`)}</SheetLabel>
            <View style={styles.chips}>
              {QUESTION_TYPES.map((type) => {
                const on = draft.type === type;
                return (
                  <TouchableOpacity
                    key={type}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => patch({ type, options: isChoiceType(type) ? draft.options || [] : undefined })}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{typeLabel(type)}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {isChoiceType(draft.type) && (
              <>
                <SheetLabel>{t(`${K}.options`)}</SheetLabel>
                {(draft.options || []).length > 0 && (
                  <View style={styles.chips}>
                    {(draft.options || []).map((o) => (
                      <View key={o} style={styles.optionChip}>
                        <Text style={styles.chipText}>{o}</Text>
                        <TouchableOpacity
                          onPress={() => patch({ options: (draft.options || []).filter((x) => x !== o) })}
                          accessibilityRole="button"
                          accessibilityLabel={`${t(`${K}.remove`)} ${o}`}
                          hitSlop={8}
                        >
                          <X size={14} color={colors.textSecondary} />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                )}
                <View style={styles.optionRow}>
                  <View style={{ flex: 1 }}>
                    <SheetInput
                      value={optionText}
                      onChangeText={setOptionText}
                      onSubmitEditing={addOption}
                      placeholder={t(`${K}.optionPlaceholder`)}
                      maxLength={QUESTION_OPTION_MAX}
                      returnKeyType="done"
                    />
                  </View>
                  <TouchableOpacity style={styles.optionAdd} onPress={addOption} accessibilityRole="button">
                    <Plus size={16} color={colors.text} />
                    <Text style={styles.chipText}>{t(`${K}.optionAdd`)}</Text>
                  </TouchableOpacity>
                </View>
              </>
            )}

            <SheetLabel>{t(`${K}.scope`)}</SheetLabel>
            <View style={styles.chips}>
              {(['order', 'attendee'] as const).map((scope) => {
                const on = draft.scope === scope;
                return (
                  <TouchableOpacity
                    key={scope}
                    style={[styles.chip, on && styles.chipOn]}
                    onPress={() => patch({ scope })}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: on }}
                  >
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{t(`${K}.scope_${scope}`)}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {(
              [
                ['required', t(`${K}.required`)],
                ['show_at_door', t(`${K}.showAtDoor`)],
                ['sensitive', t(`${K}.sensitive`)],
              ] as const
            ).map(([field, label]) => (
              <View key={field} style={styles.switchRow}>
                <Text style={[styles.switchLabel, { flex: 1 }]}>{label}</Text>
                <Switch
                  value={draft[field] === true}
                  onValueChange={(v) => patch({ [field]: v } as Partial<RegistrationQuestion>)}
                  trackColor={{ true: colors.primary, false: colors.border }}
                />
              </View>
            ))}
            {draft.sensitive ? (
              <View style={styles.privacy}>
                <Lock size={14} color={colors.textSecondary} />
                <Text style={[styles.hint, { flex: 1, marginTop: 0 }]}>{t(`${K}.privacyNote`)}</Text>
              </View>
            ) : null}
          </View>
        )}
      </FormSheet>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
    title: { fontSize: 15, fontWeight: '700', color: colors.text },
    info: { fontSize: 13, color: colors.textSecondary, marginBottom: 10 },
    hint: { fontSize: 12, color: colors.textTertiary, marginTop: 2, marginBottom: 6 },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingVertical: 10,
      paddingHorizontal: 12,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      marginBottom: 8,
    },
    cardName: { fontSize: 15, fontWeight: '600', color: colors.text },
    cardMeta: { marginTop: 2, fontSize: 12, color: colors.textSecondary },
    reorder: { gap: 8, paddingLeft: 4 },
    addRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
    addText: { fontSize: 15, fontWeight: '600', color: colors.text },
    chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 },
    presetChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: radius.chip,
      backgroundColor: colors.surface,
    },
    presetText: { fontSize: 13, fontWeight: '600', color: colors.text },
    chip: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: radius.chip,
      backgroundColor: colors.surfaceRaised ?? colors.background,
    },
    chipOn: { backgroundColor: colors.primary },
    chipText: { fontSize: 13, fontWeight: '600', color: colors.text },
    chipTextOn: { color: '#FFFFFF' },
    optionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingLeft: 12,
      paddingRight: 8,
      paddingVertical: 6,
      borderRadius: radius.chip,
      backgroundColor: colors.surfaceRaised ?? colors.background,
    },
    optionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    optionAdd: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      height: 48,
      paddingHorizontal: 14,
      borderRadius: radius.md,
      backgroundColor: colors.surfaceRaised ?? colors.background,
    },
    switchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 10 },
    switchLabel: { fontSize: 15, color: colors.text, fontWeight: '600' },
    privacy: { flexDirection: 'row', gap: 8, alignItems: 'flex-start', marginTop: 10 },
    problem: { fontSize: 13, color: colors.error },
    removeLink: { alignItems: 'center', paddingVertical: 4 },
    removeText: { fontSize: 14, color: colors.error, fontWeight: '600' },
  });
