/**
 * The app's organizer Statements and Settings (event defaults, security).
 *
 * Statements: the app asks POST /api/organizer/statements/link for a signed
 * link, through backendJson, so the request carries the user's ID token (and
 * the acting org when acting for someone else's). The month is validated
 * before any request. The signed link itself (lib/statements/link.ts) is
 * checked here too: tamper, expiry and the secret rule.
 *
 * @jest-environment node
 */

const mockUser = { uid: 'u1', getIdToken: jest.fn(async () => 'id-token-1') }
jest.mock('@/mobile/config/firebase', () => ({
  auth: {
    get currentUser() {
      return mockUser
    },
  },
}))
jest.mock('firebase/auth', () => ({ onAuthStateChanged: jest.fn() }))

import {
  StatementError,
  isValidStatementMonth,
  recentStatementMonths,
  requestStatementLink,
  statementLang,
} from '@/mobile/lib/api/statements'
import { API_BASE_URL } from '@/mobile/lib/api/backend'
import { setActingOrgHeader } from '@/mobile/lib/activeOrgState'
import { loadOrgDefaults, normalizeOrgDefaults, saveOrgDefaults } from '@/mobile/lib/api/orgDefaults'
import { eventDefaultOptions, readEventDefaults } from '@/lib/organizer/eventDefaults'
import { checkPasswordChange, hasPasswordProvider, passwordChangeErrorFor } from '@/mobile/lib/changePassword'
import { nativeOrganizerRoute } from '@/mobile/lib/organizerWebRoutes'
import { monthRange } from '@/lib/statements/monthly'
import {
  STATEMENT_LINK_TTL_SECONDS,
  createStatementToken,
  statementLinkSecret,
  verifyStatementToken,
} from '@/lib/statements/link'

;(global as any).__DEV__ = false

const NOW = new Date('2026-11-28T12:00:00Z')

function jsonResponse(status: number, body: unknown) {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    url: 'x',
    headers: { get: () => null },
    text: async () => text,
  }
}

let fetchMock: jest.Mock
beforeEach(() => {
  fetchMock = jest.fn()
  ;(global as any).fetch = fetchMock
  setActingOrgHeader(null)
  mockUser.getIdToken.mockClear()
  // backendJson logs handled 4xx answers; expected here.
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

describe('statement months', () => {
  it('lists the last 12 months, newest first', () => {
    const months = recentStatementMonths(NOW)
    expect(months).toHaveLength(12)
    expect(months[0]).toBe('2026-11')
    expect(months[11]).toBe('2025-12')
  })

  it('validates like the server (monthRange)', () => {
    const cases = ['2026-11', '2026-12', '2027-01', '2019-12', '2020-01', '2026-13', '2026-00', '2026-1', 'nope', '', null]
    for (const c of cases) {
      expect([c, isValidStatementMonth(c, NOW)]).toEqual([c, monthRange(String(c ?? ''), NOW) !== null])
    }
  })

  it('picks the file language: French, Kreyòl or English', () => {
    expect(statementLang('fr')).toBe('fr')
    expect(statementLang('fr-CA')).toBe('fr')
    expect(statementLang('ht')).toBe('ht')
    expect(statementLang('de')).toBe('en')
    expect(statementLang(undefined)).toBe('en')
  })
})

describe('requestStatementLink', () => {
  const goodUrl = `${API_BASE_URL}/api/organizer/statements/file?t=abc.def`

  it('POSTs the month with the ID token and returns the signed URL', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { url: goodUrl }))
    await expect(requestStatementLink('2026-10', 'pdf', 'fr', NOW)).resolves.toBe(goodUrl)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${API_BASE_URL}/api/organizer/statements/link`)
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer id-token-1')
    expect(JSON.parse(init.body)).toEqual({ month: '2026-10', format: 'pdf', lang: 'fr' })
    // Own org: no acting-org header.
    expect(init.headers['X-Tikem-Org']).toBeUndefined()
  })

  it('sends the acting org when acting for a team', async () => {
    setActingOrgHeader('org-9')
    fetchMock.mockResolvedValue(jsonResponse(200, { url: goodUrl }))
    await requestStatementLink('2026-10', 'csv', 'en', NOW)
    expect(fetchMock.mock.calls[0][1].headers['X-Tikem-Org']).toBe('org-9')
  })

  it('refuses a bad month or format before any request', async () => {
    for (const m of ['2027-01', '2026-13', '26-10', '']) {
      await expect(requestStatementLink(m, 'pdf', 'en', NOW)).rejects.toMatchObject({ code: 'bad_month' })
    }
    await expect(requestStatementLink('2026-10', 'xls' as any, 'en', NOW)).rejects.toMatchObject({ code: 'bad_format' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('maps a finance refusal and refuses a link on another origin', async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, { error: 'no', code: 'no_finance' }))
    await expect(requestStatementLink('2026-10', 'pdf', 'en', NOW)).rejects.toBeInstanceOf(StatementError)
    await expect(requestStatementLink('2026-10', 'pdf', 'en', NOW)).rejects.toMatchObject({ code: 'no_finance' })

    fetchMock.mockResolvedValue(jsonResponse(200, { url: 'https://evil.example/api/organizer/statements/file?t=x' }))
    await expect(requestStatementLink('2026-10', 'pdf', 'en', NOW)).rejects.toMatchObject({ code: 'failed' })
    fetchMock.mockResolvedValue(jsonResponse(200, { url: `${API_BASE_URL}/somewhere-else` }))
    await expect(requestStatementLink('2026-10', 'pdf', 'en', NOW)).rejects.toMatchObject({ code: 'failed' })
  })
})

describe('signed statement links (server)', () => {
  const secret = Buffer.from('s'.repeat(40))
  const claims = { orgId: 'org1', userId: 'u1', month: '2026-10', format: 'pdf' as const, lang: 'en' as const }
  const t0 = Date.parse('2026-11-28T12:00:00Z')

  it('round-trips and expires', () => {
    const tok = createStatementToken(claims, secret, t0)
    const ok = verifyStatementToken(tok, secret, t0 + 1000)
    expect(ok).toEqual({ ok: true, claims: { ...claims, expiresAt: Math.floor(t0 / 1000) + STATEMENT_LINK_TTL_SECONDS } })
    expect(verifyStatementToken(tok, secret, t0 + STATEMENT_LINK_TTL_SECONDS * 1000 + 1)).toEqual({ ok: false, reason: 'expired' })
  })

  it('rejects an edited token, another key, or garbage', () => {
    const tok = createStatementToken(claims, secret, t0)
    const [body, sig] = tok.split('.')
    const forged = Buffer.from(JSON.stringify({ v: 1, o: 'org2', u: 'u1', m: '2026-10', f: 'pdf', l: 'en', e: 9e9 })).toString('base64url')
    expect(verifyStatementToken(`${forged}.${sig}`, secret, t0)).toMatchObject({ ok: false, reason: 'bad_signature' })
    expect(verifyStatementToken(`${body}.${sig}`, Buffer.from('t'.repeat(40)), t0)).toMatchObject({ ok: false })
    expect(verifyStatementToken('nope', secret, t0)).toMatchObject({ ok: false, reason: 'malformed' })
    expect(verifyStatementToken(tok, null, t0)).toMatchObject({ ok: false })
  })

  it('needs a real secret: explicit (>= 32 chars) or derived, never a constant', () => {
    expect(statementLinkSecret({})).toBeNull()
    expect(statementLinkSecret({ STATEMENT_LINK_SECRET: 'short' })).toBeNull()
    expect(statementLinkSecret({ STATEMENT_LINK_SECRET: 'x'.repeat(32) })?.toString()).toBe('x'.repeat(32))
    const derived = statementLinkSecret({ FIREBASE_SERVICE_ACCOUNT_KEY: '{"k":1}' })
    expect(derived).not.toBeNull()
    expect(derived!.equals(statementLinkSecret({ FIREBASE_SERVICE_ACCOUNT_KEY: '{"k":2}' })!)).toBe(false)
  })
})

describe('event defaults', () => {
  it('normalizes the server answer with the website form’s fallbacks (Haiti first)', () => {
    const { values, options } = normalizeOrgDefaults({ default_city: '', default_categories: ['Music', 3] })
    expect(values).toEqual({
      default_city: '',
      default_country: 'HT',
      default_timezone: 'America/Port-au-Prince',
      default_currency: 'HTG',
      default_categories: ['Music'],
    })
    // An older server without options still gets a usable list.
    expect(options.currencies.map((c) => c.value)).toEqual(['HTG', 'USD'])
  })

  it('takes the choices from the server, the same list the website form uses', () => {
    const server = { ...readEventDefaults({ default_country: 'US', default_currency: 'USD' }), options: eventDefaultOptions() }
    const { values, options } = normalizeOrgDefaults(server)
    expect(values.default_country).toBe('US')
    expect(values.default_currency).toBe('USD')
    expect(options).toEqual(eventDefaultOptions())
    expect(options.countries.find((c) => c.code === 'HT')?.cities).toContain('Port-au-Prince')
  })

  it('reads and writes through the defaults API with the ID token', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { default_country: 'HT', default_city: 'Jacmel', default_timezone: 'America/Port-au-Prince', default_currency: 'HTG', default_categories: [] }),
    )
    const { values } = await loadOrgDefaults()
    expect(fetchMock.mock.calls[0][0]).toBe(`${API_BASE_URL}/api/organizer/settings/defaults`)
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer id-token-1')

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { success: true }))
    await saveOrgDefaults({ ...values, default_currency: 'USD' })
    const [, init] = fetchMock.mock.calls[1]
    expect(init.method).toBe('PUT')
    expect(init.headers.Authorization).toBe('Bearer id-token-1')
    expect(JSON.parse(init.body)).toEqual({
      default_city: 'Jacmel',
      default_country: 'HT',
      default_timezone: 'America/Port-au-Prince',
      default_currency: 'USD',
      default_categories: [],
    })
  })
})

describe('change password (same rules as the website)', () => {
  it('checks the form', () => {
    expect(checkPasswordChange('', 'longenough', 'longenough')).toBe('wrongCurrent')
    expect(checkPasswordChange('old', 'short', 'short')).toBe('tooShort')
    expect(checkPasswordChange('old', 'longenough', 'different1')).toBe('mismatch')
    expect(checkPasswordChange('old', 'longenough', 'longenough')).toBeNull()
  })

  it('maps Firebase errors', () => {
    expect(passwordChangeErrorFor('auth/invalid-credential')).toBe('wrongCurrent')
    expect(passwordChangeErrorFor('auth/too-many-requests')).toBe('tooMany')
    expect(passwordChangeErrorFor('auth/weak-password')).toBe('weak')
    expect(passwordChangeErrorFor('auth/requires-recent-login')).toBe('signedOut')
    expect(passwordChangeErrorFor('x')).toBe('failed')
  })

  it('knows password accounts', () => {
    expect(hasPasswordProvider([{ providerId: 'google.com' }, { providerId: 'password' }])).toBe(true)
    expect(hasPasswordProvider([{ providerId: 'apple.com' }])).toBe(false)
    expect(hasPasswordProvider(null)).toBe(false)
  })
})

describe('links to the website', () => {
  it('opens the native settings screen for the website’s defaults and security pages', () => {
    expect(nativeOrganizerRoute('/organizer/settings/defaults')).toEqual({ screen: 'OrganizerSettings' })
    expect(nativeOrganizerRoute('/organizer/settings/security')).toEqual({ screen: 'OrganizerSettings' })
  })
})
