'use client'

import { DiscoverEventCard } from '@/components/discover/DiscoverEventCard'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import PullToRefresh from '@/components/PullToRefresh'
import EmptyState from '@/components/EmptyState'
import LoadingSkeleton from '@/components/ui/LoadingSkeleton'
import { EditorialHeader } from '@/components/ui/EditorialHeader'
import type { Database } from '@/types/database'
import { Heart, TrendingUp } from 'lucide-react'
// DELIBERATE LAZY FIREBASE — DO NOT MAKE THIS STATIC AGAIN.
// The client SDK is ~444KB. This file was /favorites' last static importer, so
// while it held a top-level `import { db }` the whole SDK sat on the route's
// first load even though Firestore is only touched inside `loadFavorites`.
// Note a partial deferral measured ~31KB WORSE per route than none, so if you
// re-add a static Firebase import here, re-measure the route.
let _fs: Promise<
  [typeof import('firebase/firestore'), typeof import('@/lib/firebase/client')]
> | null = null
const getFirestore = async () => {
  const [fs, client] = await (_fs ??= Promise.all([
    import('firebase/firestore'),
    import('@/lib/firebase/client'),
  ]))
  return { ...fs, db: client.db }
}

type Event = Database['public']['Tables']['events']['Row']

interface FavoritesContentProps {
  userId: string
}

export default function FavoritesContent({ userId }: FavoritesContentProps) {
  const { t } = useTranslation('favorites')
  const [favoriteEvents, setFavoriteEvents] = useState<Event[]>([])
  const [loading, setLoading] = useState(true)

  const loadFavorites = useCallback(async () => {
    setLoading(true)
    try {
      const { collection, query, where, getDocs, getDoc, doc, documentId, db } = await getFirestore()

      // First, get the event IDs from favorites
      const favoritesRef = collection(db, 'event_favorites')
      const favoritesQuery = query(favoritesRef, where('user_id', '==', userId))
      const favoritesSnapshot = await getDocs(favoritesQuery)
      
      
      if (!favoritesSnapshot.empty) {
        const eventIds = favoritesSnapshot.docs.map(doc => doc.data().event_id)
        
        if (eventIds.length === 0) {
          setFavoriteEvents([])
          return
        }
        
        // Firestore 'in' queries support up to 10 items, but let's batch to be safe
        // Also, some events might not exist anymore, so we handle that gracefully
        const batchSize = 10
        const eventBatches = []
        for (let i = 0; i < eventIds.length; i += batchSize) {
          eventBatches.push(eventIds.slice(i, i + batchSize))
        }
        
        const allEvents = []
        for (const batch of eventBatches) {
          const eventsRef = collection(db, 'events')
          const eventsQuery = query(
            eventsRef,
            where(documentId(), 'in', batch)
          )
          try {
            const eventsSnapshot = await getDocs(eventsQuery)
            allEvents.push(...eventsSnapshot.docs)
          } catch {
            // A private event this account cannot read makes firestore.rules
            // refuse the whole batch: read one by one and leave those out.
            const one = await Promise.all(batch.map((id) => getDoc(doc(db, 'events', id)).catch(() => null)))
            one.forEach((s) => {
              if (s && s.exists()) allEvents.push(s as any)
            })
          }
        }
        
        
        if (allEvents.length > 0) {
          // Batch fetch all organizers (instead of N+1 queries)
          const organizerIds = Array.from(new Set(
            allEvents.map(doc => doc.data().organizer_id).filter(Boolean)
          ))
          
          const organizersMap = new Map<string, any>()
          
          if (organizerIds.length > 0) {
            // Firestore 'in' queries support up to 10 items
            const orgBatchSize = 10
            const orgBatches = []
            for (let i = 0; i < organizerIds.length; i += orgBatchSize) {
              orgBatches.push(organizerIds.slice(i, i + orgBatchSize))
            }
            
            // Fetch all organizers in parallel batches.
            // H4: cross-user read of the SAFE public projection (full_name,
            // is_verified, ...) instead of users/{uid}. Missing projections fall
            // back to the placeholder organizer below.
            const orgSnapshots = await Promise.all(
              orgBatches.map(batch => {
                const usersRef = collection(db, 'public_profiles')
                return getDocs(query(usersRef, where(documentId(), 'in', batch)))
              })
            )
            
            orgSnapshots.forEach(snapshot => {
              snapshot.docs.forEach(doc => {
                organizersMap.set(doc.id, doc.data())
              })
            })
          }
          
          // Map events with pre-fetched organizer data (no more N+1)
          const eventsWithOrganizers = allEvents.map((eventDoc) => {
            const eventData = eventDoc.data()
            const organizerData = organizersMap.get(eventData.organizer_id) || {
              full_name: 'Event Organizer',
              is_verified: false
            }
            
            return {
              id: eventDoc.id,
              title: eventData.title || '',
              description: eventData.description || '',
              start_datetime: eventData.start_datetime?.toDate?.().toISOString() || new Date().toISOString(),
              end_datetime: eventData.end_datetime?.toDate?.().toISOString() || new Date().toISOString(),
              venue_name: eventData.venue_name || '',
              address: eventData.address || '',
              country: eventData.country || 'HT',
              city: eventData.city || '',
              commune: eventData.commune || '',
              department: eventData.department || '',
              location: eventData.location || null,
              category: eventData.category || 'other',
              ticket_price: eventData.ticket_price || 0,
              currency: eventData.currency || 'HTG',
              total_tickets: eventData.total_tickets || 0,
              tickets_sold: eventData.tickets_sold || 0,
              image_url: eventData.image_url || null,
              banner_image_url: eventData.banner_image_url || eventData.image_url || null,
              organizer_id: eventData.organizer_id || '',
              is_published: eventData.is_published ?? true,
              tags: eventData.tags || [],
              created_at: eventData.created_at?.toDate?.().toISOString() || new Date().toISOString(),
              updated_at: eventData.updated_at?.toDate?.().toISOString() || new Date().toISOString(),
              users: {
                full_name: organizerData.full_name || 'Event Organizer',
                is_verified: organizerData.is_verified ?? false
              }
            } as Event
          })
          
          setFavoriteEvents(eventsWithOrganizers)
        } else {
          setFavoriteEvents([])
        }
      } else {
        setFavoriteEvents([])
      }
    } catch (error) {
      console.error('Error fetching favorites:', error)
      setFavoriteEvents([])
    } finally {
      setLoading(false)
    }
  }, [userId])

  useEffect(() => {
    void loadFavorites()
  }, [loadFavorites])

  if (loading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EditorialHeader title={t('title')} subtitle={t('subtitle')} className="mb-8" tone="dark" />
        <LoadingSkeleton rows={8} animated tone="dark" />
      </div>
    )
  }

  return (
    <PullToRefresh onRefresh={loadFavorites}>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EditorialHeader title={t('title')} subtitle={t('subtitle')} className="mb-8" tone="dark" />

        {favoriteEvents.length === 0 ? (
          <EmptyState
            icon={Heart}
            title={t('empty.title')}
            description={t('empty.description')}
            actionLabel={t('empty.action')}
            actionHref="/"
            actionIcon={TrendingUp}
            tone="dark"
          />
        ) : (
          // One poster grid at every width — a wall of flyers, phone included.
          <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:gap-6">
            {favoriteEvents.map((event) => (
              <DiscoverEventCard key={event.id} event={event} />
            ))}
          </div>
        )}
      </div>
    </PullToRefresh>
  )
}
