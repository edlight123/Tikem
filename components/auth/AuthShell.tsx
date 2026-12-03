'use client'

import { useEffect, useState, type ReactNode } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import { TikemWordmark } from '@/components/ui/TikemLogo'
import { AUTH_PHOTOS } from '@/lib/authPhotos'

/**
 * The frame around the sign-in and sign-up forms, matching the app's login
 * (mobile/components/auth/AuthBackground): a photograph of people having a
 * good time behind the italic tikèm wordmark, a different one each visit.
 *
 * Phones: the photo fills the top of the screen and fades into the black
 * canvas, the form sits below it (the app's layout, same gradient stops).
 * Tablet and desktop: a split, the photo panel on the left with the wordmark
 * and tagline over it, the form on the canvas on the right.
 *
 * The photo is picked after mount (a random pick during render would make the
 * server and client markup differ) and fades in once loaded, so the first
 * paint is the plain canvas, never a flash of the wrong photo.
 */
export function AuthShell({ children }: { children: ReactNode }) {
  const { t } = useTranslation('auth')
  const [index, setIndex] = useState<number | null>(null)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    setIndex(Math.floor(Math.random() * AUTH_PHOTOS.length))
  }, [])
  const photo = index === null ? null : AUTH_PHOTOS[index]

  return (
    <div className="relative min-h-screen bg-canvas md:grid md:grid-cols-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      {/* Photo: a top band on phones, the sticky left panel from tablet up. */}
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[66vh] overflow-hidden md:sticky md:h-screen">
        {photo ? (
          <Image
            key={photo.key}
            src={photo.src}
            alt=""
            fill
            priority
            sizes="(min-width: 1024px) 55vw, (min-width: 768px) 50vw, 100vw"
            onLoad={() => setLoaded(true)}
            className={`object-cover object-top transition-opacity duration-700 ${loaded ? 'opacity-100' : 'opacity-0'}`}
          />
        ) : null}
        {/* Phones: the app's stops. Darker at the very top, clear through the
            faces, solid canvas by 80% so the form never sits on a bright photo. */}
        <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-canvas/55 to-canvas/0 to-[28%] md:hidden" />
        <div aria-hidden className="absolute inset-0 bg-gradient-to-b from-canvas/0 from-[28%] via-canvas/70 via-[55%] to-canvas to-[80%] md:hidden" />
        {/* Tablet up: a scrim at the foot for the wordmark, a soft edge into the
            form column so the split reads as one surface. */}
        <div aria-hidden className="absolute inset-0 hidden bg-gradient-to-b from-canvas/0 from-[50%] to-canvas/90 md:block" />
        <div aria-hidden className="absolute inset-y-0 right-0 hidden w-32 bg-gradient-to-r from-canvas/0 to-canvas md:block" />

        <div className="absolute inset-x-0 bottom-0 hidden p-10 md:block lg:p-14">
          <Link href="/" className="pointer-events-auto inline-block">
            <TikemWordmark italic className="text-hero text-fg" />
          </Link>
          <p className="mt-2 max-w-xs text-sm text-fg-soft">{t('tagline')}</p>
        </div>
      </div>

      <main className="relative flex min-h-screen flex-col items-center px-5 pb-12 pt-[32vh] md:justify-center md:px-10 md:py-16">
        <div className="w-full max-w-sm">
          {/* Phones: the wordmark centred in the photo band, like the app. */}
          <div className="mb-12 text-center md:hidden">
            <Link href="/" className="inline-flex justify-center">
              <TikemWordmark italic className="text-hero text-fg" />
            </Link>
            <p className="mt-1.5 text-sm text-fg-soft">{t('tagline')}</p>
          </div>
          {children}
        </div>
      </main>
    </div>
  )
}

export default AuthShell
