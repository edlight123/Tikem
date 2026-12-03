/**
 * Adjusting the current poster (lib/posterOriginal.ts, copied byte for byte to
 * mobile/lib/posterOriginal.ts): which image to crop from, the crop round trip,
 * and the rules that accept the new fields.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  fromStoredCrop,
  isOwnStorageUrl,
  originalSize,
  pairedOriginal,
  parseStoredCrop,
  posterAdjustSource,
  reusableOriginal,
  toStoredCrop,
} from '@/lib/posterOriginal'
import { clampCrop, MAX_ZOOM } from '@/lib/imageCrop'
import { resolvePosterOriginal } from '../mobile/lib/eventSave'

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8')

const OWN = 'https://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app/o/event-images%2Fu1_1.jpg?alt=media&token=x'
const OWN_ORIG = 'https://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app/o/event-originals%2Fu1%2F1.jpg?alt=media'
const EVENTBRITE = 'https://img.evbuc.com/https%3A%2F%2Fcdn.evbuc.com%2Fimages%2F1%2Foriginal.jpg'

describe('poster original helpers', () => {
  it('ships the same source to the app', () => {
    expect(read('mobile/lib/posterOriginal.ts')).toBe(read('lib/posterOriginal.ts'))
  })

  describe('crop round trip', () => {
    const photo = { width: 4000, height: 3000 }
    const small = { width: 400, height: 500 }
    const big = { width: 800, height: 1000 }

    it('comes back to the same framing on the same frame', () => {
      const state = clampCrop(photo, small, { zoom: 2.5, x: 120, y: -40 })
      const back = fromStoredCrop(toStoredCrop(state, small), photo, small)
      expect(back.zoom).toBeCloseTo(state.zoom, 3)
      expect(back.x).toBeCloseTo(state.x, 1)
      expect(back.y).toBeCloseTo(state.y, 1)
    })

    it('scales with the frame (web dialog vs phone screen)', () => {
      const state = clampCrop(photo, small, { zoom: 2, x: 100, y: 50 })
      const back = fromStoredCrop(toStoredCrop(state, small), photo, big)
      expect(back.zoom).toBeCloseTo(2, 3)
      expect(back.x).toBeCloseTo(200, 1)
      expect(back.y).toBeCloseTo(100, 1)
    })

    it('stores fractions with 4 decimals and clamps zoom', () => {
      const s = toStoredCrop({ zoom: 99, x: 1, y: 2 }, { width: 3, height: 3 })!
      expect(s.zoom).toBe(MAX_ZOOM)
      expect(s.x).toBe(0.3333)
      expect(s.y).toBe(0.6667)
      expect(toStoredCrop({ zoom: 1, x: 0, y: 0 }, { width: 0, height: 0 })).toBeNull()
    })

    it('a missing or bad stored crop opens centred', () => {
      expect(fromStoredCrop(null, photo, small)).toEqual({ zoom: 1, x: 0, y: 0 })
      expect(fromStoredCrop({ zoom: 'x' } as any, photo, small)).toEqual({ zoom: 1, x: 0, y: 0 })
    })

    it('parses only a small numeric map', () => {
      expect(parseStoredCrop({ zoom: 1.5, x: 0.1, y: -0.2 })).toEqual({ zoom: 1.5, x: 0.1, y: -0.2 })
      expect(parseStoredCrop({ zoom: 0.5, x: 0, y: 0 })).toBeNull()
      expect(parseStoredCrop({ zoom: 6, x: 0, y: 0 })).toBeNull()
      expect(parseStoredCrop({ zoom: 1, x: 1000, y: 0 })).toBeNull()
      expect(parseStoredCrop({ zoom: 1, x: NaN, y: 0 })).toBeNull()
      expect(parseStoredCrop('1,0,0')).toBeNull()
    })
  })

  describe('which image Adjust crops from', () => {
    it('the kept original, at its last framing', () => {
      expect(posterAdjustSource({ banner: OWN, original: OWN_ORIG, crop: { zoom: 2, x: 0, y: 0.1 } })).toEqual({
        url: OWN_ORIG,
        crop: { zoom: 2, x: 0, y: 0.1 },
        fromOriginal: true,
      })
    })
    it('the poster itself for an older or imported event', () => {
      expect(posterAdjustSource({ banner: EVENTBRITE })).toEqual({ url: EVENTBRITE, crop: null, fromOriginal: false })
    })
    it('nothing for no poster or a template poster', () => {
      expect(posterAdjustSource({ banner: '' })).toBeNull()
      expect(posterAdjustSource({ banner: OWN, hasTemplate: true })).toBeNull()
      expect(posterAdjustSource({ banner: 'https://tikem.co/api/posters/render?x=1' })).toBeNull()
      expect(posterAdjustSource({ banner: 'data:image/jpeg;base64,AAA' })).toBeNull()
    })
  })

  describe('which original goes with the adjusted poster', () => {
    it('reuses the original, an own-bucket poster or a device file', () => {
      expect(reusableOriginal({ url: OWN_ORIG, crop: null, fromOriginal: true })).toBe(OWN_ORIG)
      expect(reusableOriginal({ url: OWN, crop: null, fromOriginal: false })).toBe(OWN)
      expect(reusableOriginal({ url: 'file:///cache/crop.jpg', crop: null, fromOriginal: false })).toBe('file:///cache/crop.jpg')
    })
    it('uploads a copy of an imported poster', () => {
      expect(reusableOriginal({ url: EVENTBRITE, crop: null, fromOriginal: false })).toBeNull()
    })
  })

  describe('pairing the original with its poster', () => {
    const pairing = { for: OWN, url: OWN_ORIG, crop: { zoom: 2, x: 0, y: 0 } }
    it('keeps it while the poster is the one it was cropped into', () => {
      expect(pairedOriginal(OWN, pairing)).toEqual({ banner_original_url: OWN_ORIG, banner_crop: { zoom: 2, x: 0, y: 0 } })
    })
    it('drops it once the poster changed, or for a template', () => {
      expect(pairedOriginal('https://images.unsplash.com/x', pairing)).toEqual({ banner_original_url: null, banner_crop: null })
      expect(pairedOriginal(OWN, pairing, true)).toEqual({ banner_original_url: null, banner_crop: null })
      expect(pairedOriginal(OWN, null)).toEqual({ banner_original_url: null, banner_crop: null })
    })
  })

  it('knows our buckets', () => {
    expect(isOwnStorageUrl(OWN)).toBe(true)
    expect(isOwnStorageUrl('https://storage.googleapis.com/event-haiti.appspot.com/a.jpg')).toBe(true)
    expect(isOwnStorageUrl('https://firebasestorage.googleapis.com/v0/b/other.appspot.com/o/a.jpg')).toBe(false)
    expect(isOwnStorageUrl(EVENTBRITE)).toBe(false)
    expect(isOwnStorageUrl('http://firebasestorage.googleapis.com/v0/b/event-haiti.appspot.com/o/a')).toBe(false)
  })

  it('downscales the original to 2400 on the long side, never up', () => {
    expect(originalSize({ width: 4000, height: 3000 })).toEqual({ width: 2400, height: 1800 })
    expect(originalSize({ width: 3000, height: 6000 })).toEqual({ width: 1200, height: 2400 })
    expect(originalSize({ width: 800, height: 1000 })).toEqual({ width: 800, height: 1000 })
  })
})

describe('rules for the kept original', () => {
  const fs_rules = read('firestore.rules')
  const storage = read('storage.rules')

  it('events validate banner_original_url and banner_crop on create and update', () => {
    const ev = fs_rules.slice(fs_rules.indexOf('match /events/{eventId}'), fs_rules.indexOf('match /members/{memberId}'))
    const create = ev.slice(ev.indexOf('allow create'), ev.indexOf('allow update'))
    const update = ev.slice(ev.indexOf('allow update'), ev.indexOf('allow delete'))
    expect(create).toContain('posterOriginalOk(request.resource.data)')
    expect(update).toContain('posterOriginalOk(request.resource.data)')
    const fn = fs_rules.slice(fs_rules.indexOf('function posterOriginalOk'), fs_rules.indexOf('function posterOriginalOk') + 1500)
    expect(fn).toContain("hasOnly(['zoom', 'x', 'y'])")
    expect(fn).toContain('event-haiti')
  })

  it('storage lets only the uploader write event-originals/{uid}/, images under 10MB', () => {
    const b = storage.slice(storage.indexOf('match /event-originals/{userId}/{fileName}'))
    const block = b.slice(0, b.indexOf('\n    }') + 6)
    expect(block).toContain('request.auth.uid == userId')
    expect(block).toContain('request.resource.size < 10 * 1024 * 1024')
    expect(block).toContain("contentType.matches('image/(jpeg|png|webp)')")
    expect(block).toContain('allow update: if false')
  })
})

describe('app save: the kept original (mobile/lib/eventSave)', () => {
  const crop = { zoom: 2, x: 0.1, y: 0 }

  it('uploads an original still on the phone', async () => {
    const upload = jest.fn().mockResolvedValue(OWN_ORIG)
    await expect(resolvePosterOriginal('file:///c/crop.jpg', 'file:///c/orig.jpg', crop, upload)).resolves.toEqual({
      banner_original_url: OWN_ORIG,
      banner_crop: crop,
    })
    expect(upload).toHaveBeenCalledWith('file:///c/orig.jpg')
  })

  it('keeps one already in our bucket without uploading', async () => {
    const upload = jest.fn()
    await expect(resolvePosterOriginal(OWN, OWN_ORIG, crop, upload)).resolves.toEqual({
      banner_original_url: OWN_ORIG,
      banner_crop: crop,
    })
    expect(upload).not.toHaveBeenCalled()
  })

  it('never fails the save: a failed upload just means no original', async () => {
    const upload = jest.fn().mockRejectedValue(new Error('offline'))
    await expect(resolvePosterOriginal(OWN, 'file:///c/orig.jpg', crop, upload)).resolves.toEqual({
      banner_original_url: null,
      banner_crop: null,
    })
  })

  it('drops a URL outside our bucket, and anything without a poster', async () => {
    const none = { banner_original_url: null, banner_crop: null }
    await expect(resolvePosterOriginal(OWN, EVENTBRITE, crop, jest.fn())).resolves.toEqual(none)
    await expect(resolvePosterOriginal('', OWN_ORIG, crop, jest.fn())).resolves.toEqual(none)
  })
})

describe('strings', () => {
  const langs = ['en', 'fr', 'ht']
  it.each(langs)('%s has Adjust / Replace on web and in the app', (lang) => {
    const web = JSON.parse(read(`public/locales/${lang}/common.json`)).upload
    for (const k of ['adjust', 'replace', 'adjustLoading', 'adjustUnavailable']) expect(web[k]).toBeTruthy()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const app = require(`../mobile/locales/${lang}`).default.organizerCreateEventFlow.canvas
    for (const k of ['replaceFlyer', 'adjustFlyer', 'adjustFlyerHint', 'adjustUnavailable']) expect(app[k]).toBeTruthy()
  })
})
