'use client'

/**
 * A ticket's answers to the organizer's registration questions, each under the
 * question text the person actually answered (renamed or deleted questions keep
 * their original wording). Health answers carry a lock.
 */
import { useTranslation } from 'react-i18next'
import { Lock } from 'lucide-react'
import { formatAnswerValue, type StoredAnswer } from '@/lib/registration-questions/questions'

export default function RegistrationAnswersList({
  answers,
  tone = 'dark',
}: {
  answers: Pick<StoredAnswer, 'label' | 'type' | 'value' | 'sensitive'>[]
  tone?: 'dark' | 'light'
}) {
  const { t } = useTranslation('events')
  const yesNo = {
    yes: t('registrationQuestions.yes', { defaultValue: 'Yes' }),
    no: t('registrationQuestions.no', { defaultValue: 'No' }),
  }
  const muted = tone === 'dark' ? 'text-white/60' : 'text-ink-3'
  const strong = tone === 'dark' ? 'text-white' : 'text-ink'
  if (answers.length === 0) {
    return <p className={`text-sm ${muted}`}>{t('registrationQuestions.noAnswers', { defaultValue: 'No answers.' })}</p>
  }
  return (
    <dl className="space-y-2.5">
      {answers.map((a, i) => (
        <div key={`${a.label}-${i}`}>
          <dt className={`flex items-center gap-1.5 text-xs ${muted}`}>
            {a.sensitive && <Lock className="h-3 w-3" aria-label={t('registrationQuestions.sensitiveBadge', { defaultValue: 'Private' })} />}
            {a.label}
          </dt>
          <dd className={`whitespace-pre-line break-words text-sm font-medium ${strong}`}>{formatAnswerValue(a, yesNo)}</dd>
        </div>
      ))}
    </dl>
  )
}
