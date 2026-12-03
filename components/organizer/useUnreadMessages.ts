'use client'

import { useEffect, useState } from 'react'

/**
 * Unread attendee messages for the organizer Messages tab badge.
 *
 * Fetched in the browser AFTER the page loads (never during the server render),
 * from GET /api/organizer/messages/unread-count (two aggregate counts), and
 * kept for CACHE_MS in sessionStorage per org, so moving between organizer
 * pages costs nothing. Reading a thread (MessagesClient) calls
 * noteOrganizerMessageRead(), which lowers the cached number at once.
 */
export const UNREAD_CACHE_MS = 60_000
const KEY_PREFIX = 'tikem:org-unread:'
const EVENT = 'tikem:org-unread-changed'

interface Cached {
  count: number
  at: number
}

function cacheKey(orgId: string) {
  return `${KEY_PREFIX}${orgId || 'self'}`
}

function readCache(orgId: string, now = Date.now()): Cached | null {
  try {
    const raw = window.sessionStorage.getItem(cacheKey(orgId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Cached
    if (typeof parsed?.count !== 'number' || typeof parsed?.at !== 'number') return null
    return now - parsed.at < UNREAD_CACHE_MS ? parsed : null
  } catch {
    return null
  }
}

function writeCache(orgId: string, count: number) {
  try {
    window.sessionStorage.setItem(cacheKey(orgId), JSON.stringify({ count, at: Date.now() }))
  } catch {
    // private mode / storage off: the badge just refetches next time
  }
}

/** One thread was just read: drop the badge by one everywhere on the page. */
export function noteOrganizerMessageRead() {
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const key = window.sessionStorage.key(i)
      if (!key?.startsWith(KEY_PREFIX)) continue
      const parsed = JSON.parse(window.sessionStorage.getItem(key) || 'null') as Cached | null
      if (parsed && typeof parsed.count === 'number') {
        window.sessionStorage.setItem(key, JSON.stringify({ ...parsed, count: Math.max(0, parsed.count - 1) }))
      }
    }
  } catch {
    // ignore
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: { delta: -1 } }))
}

/** The badge number for `orgId` (the acting org), or 0 until it is known. */
export function useUnreadMessages(orgId: string, enabled = true): number {
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled) return
    let alive = true
    const cached = readCache(orgId)
    if (cached) {
      setCount(cached.count)
    } else {
      // The org in the URL keeps the browser's 30 s HTTP cache per org.
      fetch(`/api/organizer/messages/unread-count?org=${encodeURIComponent(orgId)}`, { credentials: 'same-origin' })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const n = Number(data?.unreadCount)
          if (!alive || !Number.isFinite(n)) return
          writeCache(orgId, n)
          setCount(n)
        })
        .catch(() => {})
    }
    const onChange = (e: Event) => {
      const delta = Number((e as CustomEvent).detail?.delta) || 0
      setCount((c) => Math.max(0, c + delta))
    }
    window.addEventListener(EVENT, onChange)
    return () => {
      alive = false
      window.removeEventListener(EVENT, onChange)
    }
  }, [orgId, enabled])

  return count
}
