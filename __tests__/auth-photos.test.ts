/**
 * The website's sign-in photos are the app's sign-in photos (owner 2026-12-03:
 * "the login page on the website is not like the app"). Keep the web copies in
 * public/art/auth-photos byte-identical to mobile/assets/photos/auth, and every
 * file listed in lib/authPhotos.
 */
import fs from 'node:fs'
import path from 'node:path'
import { AUTH_PHOTOS } from '@/lib/authPhotos'

const root = path.join(__dirname, '..')
const appDir = path.join(root, 'mobile/assets/photos/auth')
const webDir = path.join(root, 'public/art/auth-photos')

describe('auth photos', () => {
  const appFiles = fs.readdirSync(appDir).filter((f) => f.endsWith('.jpg')).sort()

  it('lists every app photo on the web', () => {
    expect(AUTH_PHOTOS.map((p) => path.basename(p.src)).sort()).toEqual(appFiles)
  })

  it.each(appFiles)('%s matches the app copy', (file) => {
    const a = fs.readFileSync(path.join(appDir, file))
    const b = fs.readFileSync(path.join(webDir, file))
    expect(b.equals(a)).toBe(true)
  })

  it('serves them from the site itself (CSP img-src self)', () => {
    for (const p of AUTH_PHOTOS) expect(p.src.startsWith('/art/auth-photos/')).toBe(true)
  })
})
