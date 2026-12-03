import React, { useMemo, useState } from 'react';
import { Linking, StyleSheet, Text, View } from 'react-native';
import { FileSpreadsheet, FileText } from 'lucide-react-native';

import { useTheme } from '../../contexts/ThemeContext';
import { useI18n } from '../../contexts/I18nContext';
import SectionHeader from '../SectionHeader';
import SelectField from './SelectField';
import { useAppAlert } from '../AppAlert';
import { ListGroup, ListRow } from '../ui/ListRow';
import {
  StatementError,
  recentStatementMonths,
  requestStatementLink,
  statementMonthLabel,
  type StatementFormat,
} from '../../lib/api/statements';

/**
 * Earnings > Statements: pick a month, then open the PDF or CSV. The server
 * mints a short-lived signed link for the acting org (lib/api/statements.ts)
 * and the system browser downloads it; from there it can be saved or shared.
 * Shown to whoever sees the Earnings hub (the owner, or a finance admin).
 */
export default function StatementsCard() {
  const { colors } = useTheme();
  const styles = getStyles(colors);
  const { t, language } = useI18n();
  const showAlert = useAppAlert();
  const months = useMemo(() => recentStatementMonths(), []);
  const [month, setMonth] = useState(months[0]);
  const [busy, setBusy] = useState<StatementFormat | null>(null);

  const label = (m: string) => statementMonthLabel(m, language);

  const open = async (format: StatementFormat) => {
    if (busy) return;
    setBusy(format);
    try {
      const url = await requestStatementLink(month, format, language);
      await Linking.openURL(url);
    } catch (err) {
      const code = err instanceof StatementError ? err.code : 'failed';
      showAlert(
        t('organizerStatements.title'),
        code === 'no_finance' ? t('organizerStatements.noAccess') : t('organizerStatements.failed'),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.wrap}>
      <SectionHeader title={t('organizerStatements.title')} />
      <SelectField
        label={t('organizerStatements.month')}
        value={label(month)}
        options={months.map(label)}
        onSelect={(picked) => {
          const m = months.find((x) => label(x) === picked);
          if (m) setMonth(m);
        }}
      />
      <ListGroup inset={60} style={{ marginTop: 12 }}>
        <ListRow
          icon={FileText}
          title={t('organizerStatements.downloadPdf')}
          value={busy === 'pdf' ? t('organizerStatements.preparing') : undefined}
          disabled={!!busy}
          onPress={() => open('pdf')}
        />
        <ListRow
          icon={FileSpreadsheet}
          title={t('organizerStatements.downloadCsv')}
          value={busy === 'csv' ? t('organizerStatements.preparing') : undefined}
          disabled={!!busy}
          onPress={() => open('csv')}
        />
      </ListGroup>
      <Text style={styles.caption}>{t('organizerStatements.caption')}</Text>
    </View>
  );
}

const getStyles = (colors: ReturnType<typeof useTheme>['colors']) =>
  StyleSheet.create({
    wrap: {
      marginTop: 24,
    },
    caption: {
      marginTop: 8,
      fontSize: 12,
      lineHeight: 17,
      color: colors.textSecondary,
    },
  });
