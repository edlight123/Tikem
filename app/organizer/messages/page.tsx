/**
 * /organizer/messages: every event's attendee questions in one inbox, the web
 * twin of the app's organizer Messages screen (GET /api/organizer/messages
 * with no eventId). Each thread names its event; replying and marking read use
 * the same routes as the per-event inbox (/organizer/events/[id]/messages).
 * Loaded server-side with the Admin SDK: replies are not client-readable.
 */
import { requireOrgPage } from '../_lib/orgPage'
import { TranslatedPageHeader } from '@/components/organizer/ui/TranslatedPageHeader'
import { listThreadsForOrganizer, MAX_REPLY_LENGTH, MAX_THREADS_PER_PAGE } from '@/lib/organizer-messages'
import MessagesClient from '../events/[id]/messages/MessagesClient'

export const dynamic = 'force-dynamic'
export const revalidate = 0

export default async function OrganizerMessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ thread?: string | string[] }>
}) {
  const { orgId, user } = await requireOrgPage('view', '/organizer/messages')
  const rawThread = (await searchParams)?.thread
  const initialThreadId = (Array.isArray(rawThread) ? rawThread[0] : rawThread) || null
  // viewerId marks which reactions are this team member's own.
  const threads = await listThreadsForOrganizer({ organizerId: orgId, limit: MAX_THREADS_PER_PAGE, viewerId: user.id })

  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 md:py-10">
      <TranslatedPageHeader titleKey="messages_title" />
      <div className="mt-6">
        <MessagesClient
          eventTitle=""
          threads={threads}
          maxReplyLength={MAX_REPLY_LENGTH}
          initialThreadId={initialThreadId}
          showEvent
        />
      </div>
    </div>
  )
}
