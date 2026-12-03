'use client'

import { useState, useRef, useEffect } from 'react'
import Image from 'next/image'
import { useTranslation } from 'react-i18next'
import FlyerLibraryPicker from '@/components/organizer/FlyerLibraryPicker'
import { Crop, RefreshCw } from 'lucide-react'
import { useImageFramer, type FramedInfo } from '@/components/ImageCropDialog'
import { POSTER_ASPECT, SQUARE_ASPECT } from '@/lib/imageCrop'
import {
  isOwnStorageUrl,
  posterAdjustSource,
  reusableOriginal,
  type AdjustSource,
  type StoredCrop,
} from '@/lib/posterOriginal'

/** What a flyer upload also hands back: the photo it was cropped from and the framing. */
export type PosterUploadExtra = { originalUrl: string | null; crop: StoredCrop | null }

/**
 * BUNDLE: the storage shim is fetched at the point of use, not imported at
 * module scope. A static import pulled the whole Firebase client — 444KB over
 * three chunks (223 + 136 + 85) out of ~988KB of shared JS — onto the first
 * load of every route, since a route only sheds it when its LAST static
 * importer goes. Nothing here touches Firebase during render: the only use is
 * inside handleFileSelect, and even there only on the signed-in path (a guest
 * uploads through `endpoint`, which never needs the SDK at all). The module is
 * cached after the first resolve so repeat uploads don't re-await.
 *
 * Please do not hoist this back to the top of the file.
 */
let _storage: Awaited<typeof import('@/lib/firebase-db/client')>['firebaseDb']['storage'] | null = null
async function getStorage() {
  if (!_storage) _storage = (await import('@/lib/firebase-db/client')).firebaseDb.storage
  return _storage
}

/**
 * Keep the photo a poster was cropped from (lib/posterOriginal), under
 * event-originals/{uid}/ (storage.rules: the uploader's own folder, images
 * under 10MB). A new name per upload. Resolves to its download URL, or null
 * when it can't be kept: the poster itself never waits on or fails for this.
 */
async function uploadPosterOriginal(blob: Blob): Promise<string | null> {
  try {
    const uid = (await (await import('@/lib/firebase/client')).getSignedInUser())?.uid
    if (!uid) return null
    const type = /^image\/(jpeg|png|webp)$/.test(blob.type) ? blob.type : 'image/jpeg'
    const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'
    const file = new File([blob], `original.${ext}`, { type })
    const filePath = `event-originals/${uid}/${crypto.randomUUID()}.${ext}`
    const storage = await getStorage()
    const { error, data } = await storage.from('event-images').upload(filePath, file, {
      cacheControl: '3600',
      contentType: type,
    })
    if (error) throw error
    let url = data?.publicUrl
    if (!url) url = (await storage.from('event-images').getPublicUrl(filePath)).data.publicUrl
    return url || null
  } catch (err) {
    console.warn('Poster original not kept:', err)
    return null
  }
}

interface ImageUploadProps {
  currentImage?: string | null
  /**
   * `extra` (flyer with `adjustable`) carries the kept original and the
   * framing; both null when there is none (a library pick, an uncropped file).
   */
  onImageUploaded: (url: string, extra?: PosterUploadExtra) => void
  bucket?: string
  /** 'flyer' = tall portrait poster; 'square' = square brand logo (Posh-style). */
  variant?: 'default' | 'flyer' | 'square'
  /**
   * Upload through an API route (multipart POST responding { url }) instead
   * of the client Firebase SDK — how signed-out visitors upload on /create
   * (storage rules require auth; the route uses the admin SDK).
   */
  endpoint?: string
  /** Flyer only: opens the poster-template picker ("Make a poster"). */
  onMakePoster?: () => void
  /** Flyer only: offer the flyer library (off where the flyer must be the real one, e.g. Share an event). */
  library?: boolean
  /** A small thumbnail and one button (an add-on's photo), not the full dropzone. */
  compact?: boolean
  /** Told when an upload starts and ends, so a form can hold its Save until the new URL is in. */
  onUploadingChange?: (uploading: boolean) => void
  /**
   * Flyer: offer "Adjust" (re-frame the current poster) next to "Replace", and
   * keep the original of every crop (lib/posterOriginal). Off for a template
   * poster, which is redrawn on save.
   */
  adjustable?: boolean
  /** The photo the current poster was cropped from (events.banner_original_url). */
  originalImage?: string | null
  /** Where the frame sat on it (events.banner_crop). */
  originalCrop?: StoredCrop | null
}

export default function ImageUpload({
  currentImage,
  onImageUploaded,
  bucket = 'event-images',
  variant = 'default',
  endpoint,
  onMakePoster,
  library = true,
  compact = false,
  onUploadingChange,
  adjustable = false,
  originalImage = null,
  originalCrop = null,
}: ImageUploadProps) {
  const [uploading, setUploading] = useState(false)
  const [preview, setPreview] = useState<string | null>(currentImage || null)
  const [error, setError] = useState<string | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { t } = useTranslation('common')

  // A parent can set currentImage AFTER mount (the composer's draft restore
  // does) — without this sync the slot renders empty while the form actually
  // holds a poster URL. Never clobber an in-flight local preview.
  useEffect(() => {
    if (!uploading && currentImage && currentImage !== preview) {
      setPreview(currentImage)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentImage])

  // Flyers are framed 4:5 and logos 1:1 before upload (pinch, drag, zoom;
  // components/ImageCropDialog). The plain variant keeps its own shape. Library
  // and template posters never pass through here, so they are not cropped.
  const cropAspect = variant === 'flyer' ? POSTER_ASPECT : variant === 'square' ? SQUARE_ASPECT : null

  // ── Adjust: re-frame the current poster ──
  // Originals are kept only for a signed-in upload through the client SDK
  // (storage.rules: event-originals/{uid}/). A guest upload keeps none, and
  // Adjust then crops from the poster itself.
  const keepsOriginals = adjustable && variant === 'flyer' && !endpoint
  const adjustSource = keepsOriginals
    ? posterAdjustSource({ banner: currentImage, original: originalImage, crop: originalCrop })
    : null
  /** The Adjust in progress (the crop dialog is open on its image). */
  const adjusting = useRef<AdjustSource | null>(null)
  const [adjustLoading, setAdjustLoading] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  /** Posters that couldn't be fetched here: only Replace is offered for them. */
  const [unfetchable, setUnfetchable] = useState<string[]>([])
  const prefetched = useRef<{ url: string; blob: Blob } | null>(null)
  const markUnfetchable = (url: string) => setUnfetchable((u) => (u.includes(url) ? u : [...u, url]))

  async function fetchImage(url: string): Promise<Blob> {
    if (prefetched.current?.url === url) return prefetched.current.blob
    // Client-side only, never through our server (SSRF policy). Our bucket
    // (cors.json) and most CDNs allow it; a host that doesn't gets Replace only.
    const res = await fetch(url, { mode: 'cors', credentials: 'omit' })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    if (!blob.size) throw new Error('empty')
    prefetched.current = { url, blob }
    return blob
  }

  // An imported poster (Eventbrite, another site) is fetched once up front:
  // if the browser can't read it, Adjust is never offered for it.
  const probeUrl =
    adjustSource && !isOwnStorageUrl(adjustSource.url) && /^https?:\/\//i.test(adjustSource.url) ? adjustSource.url : null
  useEffect(() => {
    if (!probeUrl) return
    let live = true
    fetchImage(probeUrl).catch(() => {
      if (live) markUnfetchable(probeUrl)
    })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [probeUrl])

  const canAdjust = !!adjustSource && !uploading && !unfetchable.includes(adjustSource.url)
  const adjustUnavailableText = () =>
    t('upload.adjustUnavailable', { defaultValue: "This poster can't be adjusted here. Replace it instead." })

  const framer = useImageFramer(cropAspect ?? POSTER_ASPECT, onFramed, { keepOriginal: keepsOriginals })

  function onFramed(file: File, info: FramedInfo) {
    const source = info.adjust ? adjusting.current : null
    adjusting.current = null
    // Adjust on a poster the browser can't draw: the poster stays as it is.
    if (info.adjust && !info.cropped) {
      if (source) markUnfetchable(source.url)
      setNotice(adjustUnavailableText())
      return
    }
    if (!keepsOriginals || !info.cropped) return void uploadFile(file)
    // Adjusting: the original it came from is kept as is (or the poster itself
    // when it is already in our bucket); an imported poster gets a copy of the
    // photo it was cropped from.
    const reuse = source ? reusableOriginal(source) : null
    void uploadFile(file, { original: reuse ?? info.original ?? null, crop: info.crop ?? null })
  }

  async function startAdjust() {
    const src = adjustSource
    if (!src || adjustLoading) return
    setError(null)
    setNotice(null)
    setAdjustLoading(true)
    try {
      const blob = await fetchImage(src.url)
      adjusting.current = src
      framer.open(new File([blob], 'poster.jpg', { type: blob.type || 'image/jpeg' }), {
        initialCrop: src.crop,
        adjust: true,
      })
    } catch {
      markUnfetchable(src.url)
      setNotice(adjustUnavailableText())
    } finally {
      setAdjustLoading(false)
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setNotice(null)
    if (cropAspect != null) {
      framer.onInputChange(e)
      return
    }
    const file = e.target.files?.[0]
    // Picking the same file again must fire onChange again.
    e.target.value = ''
    if (file) void uploadFile(file)
  }

  /**
   * `keep` (a flyer that keeps its original): the original as a URL already
   * stored, or the downscaled photo to upload beside the crop. That upload
   * never fails the poster: without it the poster just has no original.
   */
  async function uploadFile(file: File, keep?: { original: string | Blob | null; crop: StoredCrop | null }) {

    // Validate file type
    // Only the types storage.rules accepts (an SVG/AVIF/BMP was refused
    // there with a vague permission error).
    if (!/^image\/(jpeg|png|webp|heic|heif|gif)$/.test(file.type)) {
      setError(t('upload.errType', { defaultValue: 'Please select an image file' }))
      return
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      setError(t('upload.errSize', { defaultValue: 'Image must be less than 5MB' }))
      return
    }

    setError(null)
    setUploading(true)
    onUploadingChange?.(true)
    try {
      // Create preview
      const reader = new FileReader()
      reader.onload = (e) => {
        setPreview(e.target?.result as string)
      }
      reader.readAsDataURL(file)

      // API-route upload (guest mode): the server does the storage write.
      if (endpoint) {
        const form = new FormData()
        form.append('file', file)
        const res = await fetch(endpoint, { method: 'POST', body: form })
        const body = await res.json().catch(() => ({}))
        if (!res.ok || !body?.url) {
          throw new Error(body?.error || 'Upload failed. Please try again.')
        }
        onImageUploaded(body.url)
        return
      }

      // Upload to Firebase Storage
      const fileExt = file.name.split('.').pop()
      // storage.rules only lets a signed-in user write event-images/{uid}_*:
      // a bare UUID name was refused for everyone ("you don't have
      // permission"), e.g. the logo on the Create organization step.
      const uid = (await (await import('@/lib/firebase/client')).getSignedInUser())?.uid
      if (!uid) {
        throw Object.assign(new Error('Not signed in'), { code: 'storage/unauthenticated' })
      }
      const fileName = `${uid}_${crypto.randomUUID()}.${fileExt}`
      const filePath = `event-images/${fileName}`

      console.log('Uploading file:', filePath)
      const storage = await getStorage()
      const { error: uploadError, data } = await storage
        .from(bucket)
        .upload(filePath, file, {
          cacheControl: '3600',
          upsert: false,
        })

      if (uploadError) {
        console.error('Upload error:', uploadError)
        throw uploadError
      }

      console.log('Upload data:', data)
      
      // Use the publicUrl from upload response if available, otherwise fetch it
      let publicUrl = data?.publicUrl
      
      if (!publicUrl) {
        console.log('Getting public URL for:', filePath)
        const urlResult = await storage
          .from(bucket)
          .getPublicUrl(filePath)
        publicUrl = urlResult.data.publicUrl
      }

      // Never report success without a real URL — otherwise the form thinks the
      // banner is set while banner_image_url is empty, and publish fails later.
      if (!publicUrl) {
        throw new Error('Upload did not return a public URL')
      }

      console.log('Final public URL:', publicUrl)
      if (keepsOriginals) {
        const originalUrl = !keep?.original
          ? null
          : typeof keep.original === 'string'
            ? keep.original
            : await uploadPosterOriginal(keep.original)
        onImageUploaded(publicUrl, { originalUrl, crop: originalUrl ? (keep?.crop ?? null) : null })
      } else {
        onImageUploaded(publicUrl)
      }
    } catch (err: any) {
      console.error('Upload error:', err)
      const code: string = err?.code || ''
      const rawMessage: string = err?.message || ''
      let message = 'Failed to upload image. Please try again.'
      if (code === 'storage/quota-exceeded' || /quota/i.test(rawMessage)) {
        message = 'Image storage is temporarily unavailable. Your event was not saved with this image, please try again shortly or contact support.'
      } else if (code === 'storage/unauthorized' || code === 'storage/unauthenticated') {
        message = "You don't have permission to upload right now. Please sign in again and retry."
      } else if (code === 'storage/retry-limit-exceeded') {
        message = 'The upload timed out. Check your connection and try again.'
      } else if (rawMessage) {
        message = rawMessage
      }
      setError(message)
      setPreview(currentImage || null)
    } finally {
      setUploading(false)
      onUploadingChange?.(false)
    }
  }

  // Picking library artwork is not an upload: the image already lives on a CDN
  // the app allows, so the URL goes straight to the form. That is what makes it
  // work for signed-out visitors on /create with no round trip at all.
  function pickFromLibrary(url: string) {
    setError(null)
    setPreview(url)
    if (keepsOriginals) onImageUploaded(url, { originalUrl: null, crop: null })
    else onImageUploaded(url)
    setLibraryOpen(false)
  }

  const isFlyer = variant === 'flyer'
  const isSquare = variant === 'square'
  const frame = isFlyer ? 'aspect-[4/5]' : isSquare ? 'aspect-square' : 'h-64'
  const ctaLabel = isFlyer
    ? t('upload.flyer', { defaultValue: 'Upload your flyer' })
    : isSquare
      ? t('upload.logo', { defaultValue: 'Upload logo' })
      : t('upload.image', { defaultValue: 'Upload image' })
  const changeLabel = isFlyer
    ? t('upload.changeFlyer', { defaultValue: 'Change flyer' })
    : isSquare
      ? t('upload.changeLogo', { defaultValue: 'Change logo' })
      : t('upload.changeImage', { defaultValue: 'Change image' })

  // Cool, Posh-style dropzone backdrop: a teal glow over a faint perspective grid.
  const coolBg: React.CSSProperties =
    isFlyer || isSquare
      ? {
          backgroundColor: '#0c0e0d',
          backgroundImage: [
            'radial-gradient(125% 90% at 50% -10%, rgba(20,184,166,0.22), rgba(20,184,166,0.04) 45%, transparent 70%)',
            'linear-gradient(rgba(255,255,255,0.045) 1px, transparent 1px)',
            'linear-gradient(90deg, rgba(255,255,255,0.045) 1px, transparent 1px)',
          ].join(', '),
          backgroundSize: '100% 100%, 28px 28px, 28px 28px',
        }
      : {}

  if (compact) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <div className="h-14 w-14 shrink-0 overflow-hidden rounded bg-surface">
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={preview} alt="" className="h-full w-full object-cover" />
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="h-10 rounded bg-surface px-4 text-sm font-semibold text-fg-soft hover:bg-surface-high hover:text-fg disabled:opacity-50"
          >
            {uploading
              ? t('upload.uploading', { defaultValue: 'Uploading…' })
              : preview
                ? t('upload.changePhoto', { defaultValue: 'Change photo' })
                : t('upload.addPhoto', { defaultValue: 'Add a photo' })}
          </button>
        </div>
        {framer.dialog}
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/gif"
          onChange={handleFileSelect}
          className="hidden"
          disabled={uploading}
        />
        {error && <p className="text-sm text-danger-soft">{error}</p>}
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="relative">
        {preview ? (
          <div className="group relative">
            <div className={`relative w-full ${frame}`}>
              <Image
                src={preview}
                alt="Preview"
                fill
                sizes="(max-width: 1024px) 100vw, 360px"
                // A holiday template's live preview (/api/posters/preview?…)
                // is already a sized JPEG; the optimizer refuses local query strings.
                unoptimized={preview.startsWith('/api/')}
                className="rounded-2xl  object-cover"
              />
            </div>
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-2xl bg-scrim-light opacity-0 transition-opacity group-hover:opacity-100">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded bg-inverse px-4 py-2 text-sm font-semibold text-surface-solid transition hover:bg-inverse-hover"
              >
                {changeLabel}
              </button>
              {isFlyer && library && (
                <button
                  type="button"
                  onClick={() => setLibraryOpen(true)}
                  className="rounded border border-fg/40 px-4 py-2 text-sm font-semibold text-fg transition hover:bg-surface-raised"
                >
                  {t('upload.browseLibrary', { defaultValue: 'Browse library' })}
                </button>
              )}
              {isFlyer && onMakePoster && (
                <button
                  type="button"
                  onClick={onMakePoster}
                  className="rounded bg-surface-high px-4 py-2 text-sm font-semibold text-fg transition hover:bg-fg/20"
                >
                  {t('composer.posterTemplates.title', { defaultValue: 'Make a poster' })}
                </button>
              )}
            </div>
          </div>
        ) : (
          // The empty state offers both doors. Upload stays the primary
          // action — most organizers have a flyer — but "browse the library"
          // is the escape hatch for the ones who don't, who would otherwise
          // publish an event with no image at all.
          <div
            style={coolBg}
            className={`group/flyer relative flex w-full ${frame} flex-col items-center justify-center overflow-hidden rounded-2xl text-fg-subtle`}
          >
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="rounded bg-inverse px-5 py-2.5 text-sm font-semibold text-surface-solid shadow-lg transition-transform group-hover/flyer:scale-105"
            >
              {ctaLabel}
            </button>
            <span className="mt-3 text-xs text-fg-subtle">
              {t('upload.formats', { defaultValue: 'PNG or JPG · up to 5MB' })}
            </span>
            {isFlyer && library && (
              <button
                type="button"
                onClick={() => setLibraryOpen(true)}
                className="mt-4 text-xs font-semibold text-fg-muted underline decoration-fg-faint underline-offset-4 transition-colors hover:text-fg"
              >
                {t('upload.noFlyer', { defaultValue: 'No flyer? Choose from our library' })}
              </button>
            )}
            {isFlyer && onMakePoster && (
              <button
                type="button"
                onClick={onMakePoster}
                className="mt-2.5 text-xs font-semibold text-fg-muted underline decoration-fg-faint underline-offset-4 transition-colors hover:text-fg"
              >
                {t('composer.posterTemplates.cta', { defaultValue: 'Or make one from a template' })}
              </button>
            )}
          </div>
        )}

        {framer.dialog}

        {libraryOpen && (
          <FlyerLibraryPicker
            current={preview}
            onPick={pickFromLibrary}
            onClose={() => setLibraryOpen(false)}
          />
        )}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/gif"
          onChange={handleFileSelect}
          className="hidden"
          disabled={uploading}
        />
      </div>

      {/* Adjust / Replace, always visible (touch screens have no hover). */}
      {keepsOriginals && preview && (
        <div className="flex items-center gap-2">
          {canAdjust && (
            <button
              type="button"
              onClick={startAdjust}
              disabled={adjustLoading}
              className="inline-flex h-10 items-center gap-1.5 rounded bg-surface px-4 text-sm font-semibold text-fg-soft transition hover:bg-surface-high hover:text-fg disabled:opacity-50"
            >
              <Crop className="h-4 w-4" strokeWidth={1.75} aria-hidden />
              {adjustLoading
                ? t('upload.adjustLoading', { defaultValue: 'Opening…' })
                : t('upload.adjust', { defaultValue: 'Adjust' })}
            </button>
          )}
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
            className="inline-flex h-10 items-center gap-1.5 rounded bg-surface px-4 text-sm font-semibold text-fg-soft transition hover:bg-surface-high hover:text-fg disabled:opacity-50"
          >
            <RefreshCw className="h-4 w-4" strokeWidth={1.75} aria-hidden />
            {t('upload.replace', { defaultValue: 'Replace' })}
          </button>
        </div>
      )}

      {notice && <p className="text-sm text-fg-muted">{notice}</p>}

      {uploading && (
        <div className="flex items-center justify-center py-2">
          <div className="h-6 w-6 animate-spin rounded-full border-b-2 border-brand-400"></div>
          <span className="ml-2 text-sm text-fg-muted">{t('upload.uploading', { defaultValue: 'Uploading…' })}</span>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-danger-strong/30 p-3 text-sm text-danger-soft">
          {error}
        </div>
      )}
    </div>
  )
}
