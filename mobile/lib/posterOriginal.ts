/**
 * Adjusting the CURRENT poster (zoom / move it again) instead of uploading a
 * new one.
 *
 * Every crop also keeps the photo it was cut from: `banner_original_url` (a
 * downscaled copy, max 2400px on the long side, JPEG 85) and `banner_crop`
 * (where the frame sat on it). "Adjust" reopens the cropper on that original at
 * the previous framing, so re-framing never re-crops an already cropped image.
 * Events from before this (or imported ones) fall back to the poster itself.
 *
 * Shared by the web composer (components/ImageUpload.tsx) and the app's
 * composer. The app cannot import from here (separate bundle), so
 * mobile/lib/posterOriginal.ts is a byte-identical copy;
 * __tests__/poster-original.test.ts fails if they drift. Edit this one, then
 * copy it over the mobile one.
 */
import { clampCrop, INITIAL_CROP, MAX_ZOOM, type CropState, type Size } from './imageCrop'

/**
 * The framing, independent of the screen it was made on: zoom (1 = the photo
 * just covers the frame) and the offset of the photo's centre from the frame's
 * centre as a FRACTION of the frame's width / height.
 */
export interface StoredCrop {
  zoom: number
  x: number
  y: number
}

/** The original is downscaled to this many pixels on its long side. */
export const ORIGINAL_MAX_SIDE = 2400
/** JPEG quality of the kept original (0..1). */
export const ORIGINAL_JPEG_QUALITY = 0.85
/** firestore.rules bound on a stored offset (in frames), a sanity limit only. */
export const STORED_OFFSET_LIMIT = 100
/** Our Storage buckets (the Montréal default, and the legacy appspot name). */
export const POSTER_BUCKETS = ['event-haiti.firebasestorage.app', 'event-haiti.appspot.com']

const round4 = (n: number) => Math.round(n * 10000) / 10000 + 0

/** Screen crop state to the stored, frame-independent shape. Null for a frame with no size. */
export function toStoredCrop(state: CropState, frame: Size): StoredCrop | null {
  if (!(frame.width > 0) || !(frame.height > 0)) return null
  const zoom = Math.min(Math.max(Number.isFinite(state.zoom) ? state.zoom : 1, 1), MAX_ZOOM)
  const lim = (v: number) => Math.min(Math.max(Number.isFinite(v) ? v : 0, -STORED_OFFSET_LIMIT), STORED_OFFSET_LIMIT)
  return { zoom: round4(zoom), x: round4(lim(state.x / frame.width)), y: round4(lim(state.y / frame.height)) }
}

/** A stored crop back to screen pixels for this frame, clamped so the photo covers it. */
export function fromStoredCrop(stored: StoredCrop | null | undefined, image: Size, frame: Size): CropState {
  const s = parseStoredCrop(stored)
  if (!s || !(frame.width > 0) || !(frame.height > 0)) return { ...INITIAL_CROP }
  return clampCrop(image, frame, { zoom: s.zoom, x: s.x * frame.width, y: s.y * frame.height })
}

/** A stored crop read off an event doc or a draft, or null when it isn't one. */
export function parseStoredCrop(raw: unknown): StoredCrop | null {
  if (!raw || typeof raw !== 'object') return null
  const { zoom, x, y } = raw as Record<string, unknown>
  if (typeof zoom !== 'number' || typeof x !== 'number' || typeof y !== 'number') return null
  if (![zoom, x, y].every(Number.isFinite)) return null
  if (zoom < 1 || zoom > MAX_ZOOM) return null
  if (Math.abs(x) > STORED_OFFSET_LIMIT || Math.abs(y) > STORED_OFFSET_LIMIT) return null
  return { zoom, x, y }
}

/** Is this an https URL to a file in one of our Storage buckets? */
export function isOwnStorageUrl(url: unknown, buckets: string[] = POSTER_BUCKETS): boolean {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return buckets.some(
    (b) =>
      (u.hostname === 'firebasestorage.googleapis.com' && u.pathname.startsWith(`/v0/b/${b}/o/`)) ||
      (u.hostname === 'storage.googleapis.com' && u.pathname.startsWith(`/${b}/`))
  )
}

/** The size to downscale an original to: at most ORIGINAL_MAX_SIDE on the long side, never upscaled. */
export function originalSize(image: Size, maxSide: number = ORIGINAL_MAX_SIDE): Size {
  const w = Math.max(1, Math.round(image.width || 1))
  const h = Math.max(1, Math.round(image.height || 1))
  const k = Math.min(1, maxSide / Math.max(w, h))
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)) }
}

/** A poster drawn from a template ("Make a poster") is redrawn on save: never cropped. */
function isTemplatePoster(url: string): boolean {
  return url.includes('/api/posters/')
}

/**
 * Which original belongs to the poster. The composers remember the original
 * together with the poster it was cropped into (`for`); once the poster is
 * anything else (a library flyer, a template, a recovered pick) the original
 * no longer applies and is dropped. Returns the two fields an event saves.
 */
export function pairedOriginal(
  banner: string | null | undefined,
  pairing: { for?: string | null; url?: string | null; crop?: unknown } | null | undefined,
  hasTemplate = false
): { banner_original_url: string | null; banner_crop: StoredCrop | null } {
  const none = { banner_original_url: null, banner_crop: null }
  if (hasTemplate || !banner || !pairing || !pairing.url || pairing.for !== banner) return none
  return { banner_original_url: pairing.url, banner_crop: parseStoredCrop(pairing.crop) }
}

export type AdjustSource = {
  /** The image the cropper opens on. */
  url: string
  /** Where the frame sat on it last time (only on the original). */
  crop: StoredCrop | null
  /** True when `url` is the kept original, false when it is the poster itself. */
  fromOriginal: boolean
}

/**
 * What "Adjust" crops from: the kept original at its last framing, else the
 * poster itself (older and imported events). Null when there is nothing to
 * adjust (no poster, or a template poster).
 */
export function posterAdjustSource(p: {
  banner?: string | null
  original?: string | null
  crop?: unknown
  hasTemplate?: boolean
}): AdjustSource | null {
  const banner = (p.banner || '').trim()
  if (!banner || p.hasTemplate || isTemplatePoster(banner) || /^data:/i.test(banner)) return null
  const original = (p.original || '').trim()
  if (original) return { url: original, crop: parseStoredCrop(p.crop), fromOriginal: true }
  return { url: banner, crop: null, fromOriginal: false }
}

/**
 * After an Adjust, which original goes with the new poster: the source itself
 * when it already is one we keep (the original, a file in our bucket, or a
 * photo still on the device that the save uploads), else `null`, meaning the
 * downscaled copy the cropper made must be uploaded (an imported poster on
 * someone else's server).
 */
export function reusableOriginal(source: AdjustSource): string | null {
  if (source.fromOriginal || isOwnStorageUrl(source.url)) return source.url
  if (!/^https?:\/\//i.test(source.url)) return source.url
  return null
}
