/**
 * /organizer/refunds: every event's refund requests in one list, the web twin of
 * the app's Refund requests screen. Rows come from GET /api/organizer/refunds
 * (read-only); Approve / Deny go through POST /api/refunds/process, exactly as
 * the per-event attendees drawer does.
 */
import { TranslatedPageHeader } from '@/components/organizer/ui/TranslatedPageHeader'
import { requireOrgPage } from '../_lib/orgPage'
import RefundsInbox from './RefundsInbox'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function OrganizerRefundsPage() {
  const ctx = await requireOrgPage('view', '/organizer/refunds')
  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 md:py-10">
      <TranslatedPageHeader titleKey="refunds_title" subtitleKey="refunds_subtitle" />
      <div className="mt-6">
        <RefundsInbox orgId={ctx.orgId} />
      </div>
    </div>
  )
}
