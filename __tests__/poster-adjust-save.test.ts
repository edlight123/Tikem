/**
 * @jest-environment node
 *
 * "Adjust" on Stephanie's imported Eventbrite events failed with "Missing or
 * insufficient permissions" (2026-11-26). Root cause: the events update rule
 * ran past Firestore's 1000-expression evaluation limit (in Tikra) once the poster's
 * original was checked on top of an Eventbrite copy's `imported` change; the
 * emulator says so, production only shows a denial. These are the static
 * guards for the fix; the behaviour against the real rules is
 * Tikra's scripts/rules-emulator/event-update.mjs (not ported: no emulator
 * harness in Tikèm yet).
 */
import { firestoreRules, eventUpdateRule, serverOnlyEventFields } from './helpers/eventRules'
import { isOwnStorageUrl } from '@/lib/posterOriginal'
import { isPermissionDenied as webDenied, shouldRetryWithoutOriginal, withoutOriginal } from '@/lib/events/originalFallback'
import { isPermissionDenied as appDenied, writeWithOriginalFallback } from '../mobile/lib/eventSave'

// Real links, as getDownloadURL() and lib/firebase/downloadUrl hand them out.
const UID = 'Xq3aZ9pLm2TbV7rK1sYd0eHfGc84'
const DOWNLOAD = `https://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app/o/event-originals%2F${UID}%2F1764200000000_k3j9x2ab.jpg?alt=media&token=0d9e8f7a-6b5c-4d3e-8f1a-2b3c4d5e6f70`
const IMPORT_COPY = `https://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app/o/event-images%2Fimports%2F${UID}%2Fa1b2c3d4e5f6a7b8c9d0.jpg?alt=media&token=1f0e7c55-2d1b-4b6a-9a51-2f4c3e8f1a77`
const LEGACY = `https://storage.googleapis.com/event-haiti.appspot.com/event-images/${UID}_1.jpg`
const APPSPOT_DOWNLOAD = `https://firebasestorage.googleapis.com/v0/b/event-haiti.appspot.com/o/event-images%2F${UID}_1.jpg?alt=media&token=abc`

/** The URL pattern posterOriginalOk matches (RE2 there; the same syntax works in JS). */
function rulesUrlPattern(): RegExp {
  const fn = firestoreRules.slice(firestoreRules.indexOf('function posterOriginalOk'))
  const m = /url\.matches\('([^']+)'\)/.exec(fn)
  if (!m) throw new Error('posterOriginalOk pattern not found')
  return new RegExp(m[1])
}

describe('posterOriginalOk accepts our real download URLs (and only ours)', () => {
  const re = rulesUrlPattern()
  it.each([DOWNLOAD, IMPORT_COPY, LEGACY, APPSPOT_DOWNLOAD])('accepts %s', (url) => {
    expect(re.test(url)).toBe(true)
    // The app only keeps what the rules accept.
    expect(isOwnStorageUrl(url)).toBe(true)
  })
  it.each([
    'https://img.evbuc.com/https%3A%2F%2Fcdn.evbuc.com%2Fimages%2F1%2Foriginal.jpg',
    'https://firebasestorage.googleapis.com/v0/b/evil.appspot.com/o/x.jpg?alt=media',
    'https://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app.evil.com/o/x.jpg',
    'http://firebasestorage.googleapis.com/v0/b/event-haiti.firebasestorage.app/o/x.jpg',
    'file:///data/user/0/co.tikem/cache/ImageManipulator/orig.jpg',
  ])('refuses %s', (url) => {
    expect(re.test(url)).toBe(false)
    expect(isOwnStorageUrl(url)).toBe(false)
  })
})

describe('the events update rule stays inside the expression budget', () => {
  const update = eventUpdateRule()

  it('checks the server-only fields with one diff', () => {
    expect(update).toContain('serverOnlyEventFieldsKept() &&')
    const fields = serverOnlyEventFields()
    for (const f of ['published_at', 'external_url', 'stats', 'cancelled_at', 'change_notice', 'seed_batch', 'inventory_shards_n', 'source_url', 'claimed_by']) {
      expect(fields).toContain(f)
    }
    // ...and no longer as one pair each.
    expect(update).not.toContain("request.resource.data.get('published_at', null) == resource.data.get('published_at', null)")
  })

  it('checks the poster original only when the write changes it', () => {
    expect(update).toContain("affectedKeys().hasAny(['banner_original_url', 'banner_crop'])")
    expect(update).toContain('|| posterOriginalOk(request.resource.data)')
  })

  it('compares the imported map only when the write changes it', () => {
    expect(update).toContain("affectedKeys().hasAny(['imported'])")
    expect(update).not.toContain("request.resource.data.get('imported', null) == resource.data.get('imported', null)")
  })
})

describe('the kept original never fails a save', () => {
  const denied = Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' })

  it('recognises a Firestore refusal by code or by message', () => {
    for (const f of [webDenied, appDenied]) {
      expect(f(denied)).toBe(true)
      expect(f(new Error('FirebaseError: Missing or insufficient permissions.'))).toBe(true)
      expect(f({ code: 'unavailable', message: 'offline' })).toBe(false)
      expect(f(null)).toBe(false)
    }
  })

  it('app: writes again without the original after a refusal', async () => {
    const write = jest.fn().mockRejectedValueOnce(denied).mockResolvedValueOnce('ok')
    const data = { title: 'x', banner_image_url: IMPORT_COPY, banner_original_url: DOWNLOAD, banner_crop: { zoom: 1.2, x: 0, y: 0 } }
    await expect(writeWithOriginalFallback(write, data)).resolves.toBe('ok')
    expect(write).toHaveBeenCalledTimes(2)
    expect(write.mock.calls[1][0]).toEqual({ ...data, banner_original_url: null, banner_crop: null })
  })

  it('app: any other failure, or a write without an original, is thrown as is', async () => {
    const offline = Object.assign(new Error('offline'), { code: 'unavailable' })
    const w1 = jest.fn().mockRejectedValue(offline)
    await expect(writeWithOriginalFallback(w1, { banner_original_url: DOWNLOAD })).rejects.toBe(offline)
    expect(w1).toHaveBeenCalledTimes(1)
    const w2 = jest.fn().mockRejectedValue(denied)
    await expect(writeWithOriginalFallback(w2, { banner_original_url: null, banner_crop: null })).rejects.toBe(denied)
    expect(w2).toHaveBeenCalledTimes(1)
  })

  it('web: retries only a refused write that carried an original', () => {
    const data = { banner_original_url: DOWNLOAD, banner_crop: { zoom: 1, x: 0, y: 0 } }
    expect(shouldRetryWithoutOriginal(denied, data)).toBe(true)
    expect(shouldRetryWithoutOriginal(null, data)).toBe(false)
    expect(shouldRetryWithoutOriginal(denied, { banner_original_url: null, banner_crop: null })).toBe(false)
    expect(shouldRetryWithoutOriginal({ code: 'unavailable' }, data)).toBe(false)
    expect(withoutOriginal(data)).toEqual({ banner_original_url: null, banner_crop: null })
  })
})

describe('a refusal reads as a sentence, not as Firestore', () => {
  const langs = ['en', 'fr', 'ht']
  it.each(langs)('%s has the web and app strings', (lang) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const web = require(`../public/locales/${lang}/common.json`).composer.toasts
    expect(web.errDenied).toBeTruthy()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const app = require(`../mobile/locales/${lang}`).default.organizerCreateEventFlow
    expect(app.saveDenied).toBeTruthy()
  })
})
