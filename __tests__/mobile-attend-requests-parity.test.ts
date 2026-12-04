/**
 * The app mirrors the approval-list rules (mobile/lib/attendRequests.ts) because
 * it cannot import lib/events/approval.ts. If the two drift, the app's sheet
 * offers a plus-one the server then refuses (or hides one it would accept).
 * Reconcile mobile/lib/attendRequests.ts with lib/events/approval.ts, which is
 * the source of truth.
 *
 * @jest-environment node
 */

jest.mock('@/mobile/lib/api/backend', () => ({ backendJson: jest.fn() }))

import * as web from '@/lib/events/approval'
import * as app from '@/mobile/lib/attendRequests'
import { MAX_FREE_TICKETS_PER_PERSON as WEB_CAP } from '@/lib/ticketPricing'
import { MAX_FREE_TICKETS_PER_PERSON as APP_CAP } from '@/mobile/lib/ticketPricing'

describe('approval-list rules: app mirrors web', () => {
  it('shares the constants and the free cap', () => {
    expect(app.PLUS_ONES_SETTING_MAX).toBe(web.PLUS_ONES_SETTING_MAX)
    expect(app.ATTEND_NOTE_MAX).toBe(web.ATTEND_NOTE_MAX)
    expect(app.PLUS_ONE_NAME_MAX).toBe(web.PLUS_ONE_NAME_MAX)
    expect(APP_CAP).toBe(WEB_CAP)
  })

  const settings: unknown[] = [0, 1, 2, 3, 4, 9, -1, '2', 'x', null, undefined, 2.5]
  const caps = [0, 1, 2, 3, 4, 10]

  it('allowedPlusOnes agrees on every setting x cap', () => {
    for (const s of settings) {
      for (const c of caps) expect([s, c, app.allowedPlusOnes(s, c)]).toEqual([s, c, web.allowedPlusOnes(s, c)])
      expect(app.allowedPlusOnes(s)).toBe(web.allowedPlusOnes(s))
    }
  })

  it('event helpers agree', () => {
    const events: any[] = [null, {}, { plus_ones_max: 3 }, { requires_approval: true }, { requires_approval: 'true' }]
    for (const e of events) {
      expect(app.plusOnesSetting(e)).toBe(web.plusOnesSetting(e))
      expect(app.eventAllowedPlusOnes(e)).toBe(web.eventAllowedPlusOnes(e))
      expect(app.eventRequiresApproval(e)).toBe(web.eventRequiresApproval(e))
    }
  })
})

import * as webDraws from '@/lib/draws/rules'
import * as appDraws from '@/mobile/lib/draws'

describe('draw rules: app mirrors web', () => {
  it('shares the constants', () => {
    expect(appDraws.BONUS_ENTRIES_MAX).toBe(webDraws.BONUS_ENTRIES_MAX)
    expect(appDraws.DRAW_CONFIRM_HOURS_MIN).toBe(webDraws.DRAW_CONFIRM_HOURS_MIN)
    expect(appDraws.DRAW_CONFIRM_HOURS_MAX).toBe(webDraws.DRAW_CONFIRM_HOURS_MAX)
    expect(appDraws.DRAW_CONFIRM_HOURS_DEFAULT).toBe(webDraws.DRAW_CONFIRM_HOURS_DEFAULT)
    expect([...appDraws.DRAW_CONFIRM_HOURS_OPTIONS]).toEqual([...webDraws.DRAW_CONFIRM_HOURS_OPTIONS])
    expect(appDraws.DRAW_REF_PARAM).toBe(webDraws.DRAW_REF_PARAM)
  })

  it('event and code helpers agree', () => {
    const events: any[] = [
      null,
      {},
      { requires_approval: true },
      { requires_approval: true, selection_mode: 'draw' },
      { requires_approval: false, selection_mode: 'draw' },
      { draw_confirm_hours: 1 },
      { draw_confirm_hours: 4.5 },
      { draw_confirm_hours: 99 },
      { draw_confirm_hours: 'x' },
    ]
    for (const e of events) {
      expect(appDraws.isDrawEvent(e)).toBe(webDraws.isDrawEvent(e))
      expect(appDraws.drawConfirmHours(e)).toBe(webDraws.drawConfirmHours(e))
    }
    for (const c of ['abcdefgh', 'ABCDEFG2', 'ABCDEF0I', ' 23456789 ', '', null, 'ABCDEFGHJ']) {
      expect(appDraws.normalizeRefCode(c)).toBe(webDraws.normalizeRefCode(c))
    }
  })
})
