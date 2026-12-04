'use client'

/**
 * An organization's photos on its public page (lib/gallery.ts): a sideways
 * strip of 4:3 photos; a click opens a full-screen viewer (arrows, swipe-free
 * keyboard: ← → Esc). Same strip as the app's mobile/components/GalleryStrip.
 *
 * The strip shows its own edges (organizer feedback in Tikra, 2026-12-03:
 * "there should be some kind of indicator to let you know to scroll left and
 * right"): an arrow and a soft fade appear on each side only while there is
 * more that way.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { GalleryPhoto } from '@/lib/gallery'

export default function GalleryStrip({ photos, orgName }: { photos: GalleryPhoto[]; orgName: string }) {
  const { t } = useTranslation('profile')
  const [open, setOpen] = useState<number | null>(null)
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  const stripRef = useRef<HTMLUListElement>(null)
  const [edges, setEdges] = useState({ back: false, forward: false })

  // scrollLeft runs negative in RTL; the magnitude is what matters.
  const measure = useCallback(() => {
    const el = stripRef.current
    if (!el) return
    const x = Math.abs(el.scrollLeft)
    setEdges({ back: x > 4, forward: x + el.clientWidth < el.scrollWidth - 4 })
  }, [])

  useEffect(() => {
    const el = stripRef.current
    if (!el) return
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [measure, photos.length])

  const scrollStrip = (d: 1 | -1) => {
    const el = stripRef.current
    if (!el) return
    const rtl = getComputedStyle(el).direction === 'rtl'
    el.scrollBy({ left: d * (rtl ? -1 : 1) * Math.max(240, el.clientWidth * 0.8), behavior: 'smooth' })
  }

  const count = photos.length
  const step = useCallback(
    (d: number) => setOpen((i) => (i == null ? i : (i + d + count) % count)),
    [count]
  )

  useEffect(() => {
    if (open == null) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null)
      else if (e.key === 'ArrowRight') step(1)
      else if (e.key === 'ArrowLeft') step(-1)
    }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, step])

  if (!count) return null
  const current = open != null ? photos[open] : null

  return (
    <>
      <div className="relative">
      <ul
        ref={stripRef}
        onScroll={measure}
        className="-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:scroll-px-0 sm:px-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {photos.map((p, i) => (
          <li key={p.url} className="shrink-0 snap-start">
            <button
              type="button"
              onClick={() => setOpen(i)}
              className="group block w-[220px] overflow-hidden rounded bg-surface outline-none focus-visible:ring-2 focus-visible:ring-fg/70 sm:w-[260px]"
              aria-label={p.caption || t('org_page.photo_of', { n: i + 1, total: count, name: orgName })}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={p.url}
                alt=""
                loading="lazy"
                className="aspect-[4/3] w-full object-cover transition-opacity group-hover:opacity-90"
              />
            </button>
            {p.caption && <p className="mt-1.5 w-[220px] truncate text-meta text-fg-subtle sm:w-[260px]">{p.caption}</p>}
          </li>
        ))}
      </ul>
      {/* Edge cues: a fade over the cut-off photo and a round arrow, centred on
          the photos (not their captions). Only on the side with more to see;
          the phone fade reaches the screen edge the strip bleeds to. */}
      {edges.back && (
        <>
          <div aria-hidden className="pointer-events-none absolute inset-y-0 -start-4 w-16 bg-gradient-to-r from-canvas to-transparent sm:start-0 rtl:bg-gradient-to-l" />
          <button
            type="button"
            onClick={() => scrollStrip(-1)}
            aria-label={t('org_page.previous')}
            className="absolute start-0 top-[82px] grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-inverse text-on-inverse shadow-lg transition-colors hover:bg-inverse-hover sm:top-[97px]"
          >
            <ChevronLeft className="h-5 w-5 rtl:rotate-180" aria-hidden />
          </button>
        </>
      )}
      {edges.forward && (
        <>
          <div aria-hidden className="pointer-events-none absolute inset-y-0 -end-4 w-16 bg-gradient-to-l from-canvas to-transparent sm:end-0 rtl:bg-gradient-to-r" />
          <button
            type="button"
            onClick={() => scrollStrip(1)}
            aria-label={t('org_page.next')}
            className="absolute end-0 top-[82px] grid h-10 w-10 -translate-y-1/2 place-items-center rounded-full bg-inverse text-on-inverse shadow-lg transition-colors hover:bg-inverse-hover sm:top-[97px]"
          >
            <ChevronRight className="h-5 w-5 rtl:rotate-180" aria-hidden />
          </button>
        </>
      )}
      </div>

      {mounted &&
        current &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={t('org_page.photos')}
            className="fixed inset-0 z-[80] flex flex-col bg-shade/95"
            onClick={() => setOpen(null)}
          >
            <div className="flex items-center justify-between px-4 py-3" onClick={(e) => e.stopPropagation()}>
              <span className="text-meta tabular-nums text-fg-muted" aria-live="polite">
                {(open ?? 0) + 1} / {count}
              </span>
              <button
                type="button"
                onClick={() => setOpen(null)}
                className="grid h-10 w-10 place-items-center rounded-full bg-surface-raised text-fg hover:bg-surface-high"
                aria-label={t('org_page.close')}
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center px-4 pb-6">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={current.url}
                alt={current.caption || ''}
                className="max-h-full max-w-full rounded object-contain"
                onClick={(e) => e.stopPropagation()}
              />
              {count > 1 && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      step(-1)
                    }}
                    className="absolute left-3 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-surface-raised text-fg hover:bg-surface-high"
                    aria-label={t('org_page.previous')}
                  >
                    <ChevronLeft className="h-5 w-5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation()
                      step(1)
                    }}
                    className="absolute right-3 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-full bg-surface-raised text-fg hover:bg-surface-high"
                    aria-label={t('org_page.next')}
                  >
                    <ChevronRight className="h-5 w-5" />
                  </button>
                </>
              )}
            </div>
            {current.caption && (
              <p className="px-6 pb-8 text-center text-body text-fg-soft" onClick={(e) => e.stopPropagation()}>
                {current.caption}
              </p>
            )}
          </div>,
          document.body
        )}
    </>
  )
}
