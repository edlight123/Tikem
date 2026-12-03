'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import { BadgeCheck, Users } from 'lucide-react'
import { EmptyState } from '@/components/ui/kit'
import { defaultAvatarUrl } from '@/lib/defaultAvatar'
import { GHOST_BTN, Panel, PanelRows, ProfileSection } from './ui'

interface Follower {
  uid: string
  displayName: string
  photoURL: string
  isVerified: boolean
}

/**
 * "Followers": who follows you, the web twin of the app's FollowersScreen
 * (owner, 2026-11-18: organizers can see their followers, not only the
 * count). Opened from the Followers stat (/profile#followers). Public profile
 * fields only (GET /api/me/followers: name, photo, verified tick); a row opens
 * that person's page.
 */
export function FollowersCard() {
  const { t } = useTranslation('profile')
  const [items, setItems] = useState<Follower[]>([])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')

  const load = useCallback(async () => {
    setStatus('loading')
    try {
      const res = await fetch('/api/me/followers', { cache: 'no-store' })
      if (!res.ok) throw new Error(`followers ${res.status}`)
      const data = await res.json()
      setItems(Array.isArray(data?.followers) ? data.followers : [])
      setStatus('ready')
    } catch (err) {
      console.error('Failed to load followers:', err)
      setStatus('error')
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  return (
    <ProfileSection title={t('dashboard.followers.title')}>
      {status === 'loading' ? (
        <Panel>
          <PanelRows>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="flex items-center gap-3.5 px-4 py-3.5 sm:px-5">
                <div className="skeleton h-11 w-11 shrink-0 rounded-full" />
                <div className="skeleton h-4 w-40 rounded" />
              </div>
            ))}
          </PanelRows>
        </Panel>
      ) : status === 'error' ? (
        <EmptyState
          title={t('dashboard.followers.load_error')}
          className="!p-8"
          action={
            <button type="button" onClick={load} className={GHOST_BTN}>
              {t('dashboard.following.retry')}
            </button>
          }
        />
      ) : items.length === 0 ? (
        <EmptyState icon={Users} title={t('dashboard.followers.empty')} className="!p-8" />
      ) : (
        <Panel>
          <PanelRows>
            {items.map((p) => (
              <Link
                key={p.uid}
                href={`/profile/organizer/${encodeURIComponent(p.uid)}?view=person`}
                className="group flex items-center gap-3 px-4 py-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 sm:gap-3.5 sm:px-5"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={p.photoURL || defaultAvatarUrl(p.uid || p.displayName)}
                  alt=""
                  className="h-11 w-11 shrink-0 rounded-full bg-surface-raised object-cover"
                />
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-body font-semibold text-fg group-hover:text-fg-soft">{p.displayName}</span>
                  {p.isVerified ? (
                    <BadgeCheck className="h-4 w-4 shrink-0 text-brand-400" aria-label={t('organizer_profile.verified')} />
                  ) : null}
                </span>
              </Link>
            ))}
          </PanelRows>
        </Panel>
      )}
    </ProfileSection>
  )
}
