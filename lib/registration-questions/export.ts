/**
 * Registration answers in the organizer's exports: one column per question in
 * the Excel attendee list, and a short "answers" line under each person on the
 * printable door sheet. Renamed or deleted questions keep their own column,
 * under the text people actually answered (answerColumns).
 */
import type { ExportColumn } from '@/lib/exports/types'
import { loadAnswersForEvent } from '@/lib/registration-questions/server'
import {
  answerColumns,
  answersByColumn,
  eventQuestions,
  formatAnswerValue,
  type AnswerColumn,
  type StoredAnswer,
} from '@/lib/registration-questions/questions'

export type AnswerExportLang = 'en' | 'fr' | 'ht'

export const YES_NO: Record<AnswerExportLang, { yes: string; no: string }> = {
  en: { yes: 'Yes', no: 'No' },
  fr: { yes: 'Oui', no: 'Non' },
  ht: { yes: 'Wi', no: 'Non' },
}

/** Column key of the i-th answer column (export keys must not collide with the fixed ones). */
export const answerCellKey = (i: number) => `rq_${i}`

/** The export columns and a per-ticket cell builder, from the event's questions and stored answers. */
export function buildAnswerExport(
  questions: ReturnType<typeof eventQuestions>,
  answers: Map<string, StoredAnswer[]>,
  lang: AnswerExportLang
): { columns: ExportColumn[]; cellsFor: (ticketId: string) => Record<string, string>; cols: AnswerColumn[] } {
  const cols = answerColumns(questions, Array.from(answers.values()))
  const columns: ExportColumn[] = cols.map((c, i) => ({ key: answerCellKey(i), header: c.label, width: 24 }))
  const yesNo = YES_NO[lang]
  return {
    cols,
    columns,
    cellsFor: (ticketId: string) => {
      const byKey = answersByColumn(answers.get(ticketId), yesNo)
      const out: Record<string, string> = {}
      cols.forEach((c, i) => {
        out[answerCellKey(i)] = byKey[c.key] || ''
      })
      return out
    },
  }
}

/** Loads the event's answers and builds the export columns. Never fails the export. */
export async function registrationAnswerExport(event: Record<string, any>, eventId: string, lang: AnswerExportLang) {
  let answers = new Map<string, StoredAnswer[]>()
  try {
    answers = await loadAnswersForEvent(eventId)
  } catch (err) {
    console.error('[registration-answers] export load failed', (err as any)?.message)
  }
  return buildAnswerExport(eventQuestions(event), answers, lang)
}

/** "Label: answer" lines for the door sheet (at most `max`, each one line). */
export function doorSheetLines(list: StoredAnswer[] | undefined, lang: AnswerExportLang, max = 3): string[] {
  const yesNo = YES_NO[lang]
  return (list || []).slice(0, max).map((a) => `${a.label}: ${formatAnswerValue(a, yesNo)}`)
}
