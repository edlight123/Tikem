/** @jest-environment node */
import {
  dailyViewsCapKey,
  dailyViewsCopy,
  dailyViewsText,
  formatDelta,
  isUpcomingEvent,
  pickPerRecipient,
  type DailyViewsCandidate,
} from '@/lib/notifications/daily-views'
import { decideSend, isCategoryEnabled } from '@/lib/notifications/policy'

const c = (eventId: string, views: number, delta = 0, orgId = 'org1'): DailyViewsCandidate => ({
  eventId,
  title: `Event ${eventId}`,
  orgId,
  day: '2026-11-27',
  views,
  delta,
})

describe('daily views summary', () => {
  const now = new Date('2026-11-28T17:00:00Z')

  it('only covers events that have not ended', () => {
    expect(isUpcomingEvent({ start_datetime: '2026-12-05T20:00:00Z' }, now)).toBe(true)
    expect(isUpcomingEvent({ start_datetime: '2026-11-28T10:00:00Z', end_datetime: '2026-11-28T23:00:00Z' }, now)).toBe(true)
    expect(isUpcomingEvent({ start_datetime: '2026-11-20T20:00:00Z' }, now)).toBe(false)
    expect(isUpcomingEvent({ start_datetime: { toDate: () => new Date('2026-12-01T00:00:00Z') } }, now)).toBe(true)
    expect(isUpcomingEvent({}, now)).toBe(false)
  })

  it('sends one per person: the event with the most views yesterday', () => {
    const plan = pickPerRecipient([
      { userId: 'owner', candidate: c('a', 10, 2) },
      { userId: 'owner', candidate: c('b', 42, 12) },
      { userId: 'manager', candidate: c('a', 10, 2) },
      // On two orgs: still only one message.
      { userId: 'manager', candidate: c('z', 5, 5, 'org2') },
      { userId: 'nobody', candidate: c('q', 0) },
    ])
    expect(plan.size).toBe(2)
    expect(plan.get('owner')?.eventId).toBe('b')
    expect(plan.get('manager')?.eventId).toBe('a')
  })

  it('breaks ties by the bigger rise, then by id', () => {
    expect(pickPerRecipient([{ userId: 'u', candidate: c('a', 10, 1) }, { userId: 'u', candidate: c('b', 10, 4) }]).get('u')?.eventId).toBe('b')
    expect(pickPerRecipient([{ userId: 'u', candidate: c('b', 10, 1) }, { userId: 'u', candidate: c('a', 10, 1) }]).get('u')?.eventId).toBe('a')
  })

  it('caps at one per person per UTC day, whichever run reaches them', () => {
    expect(dailyViewsCapKey(new Date('2026-11-28T06:00:00Z'))).toBe(dailyViewsCapKey(new Date('2026-11-28T17:00:00Z')))
    expect(dailyViewsCapKey(new Date('2026-11-29T06:00:00Z'))).not.toBe(dailyViewsCapKey(new Date('2026-11-28T17:00:00Z')))
  })

  it('writes the owner sentence, with the change from the day before', () => {
    const t = dailyViewsText('en')
    expect(dailyViewsCopy(t, { title: 'Kompa Night', views: 42, delta: 12 })).toEqual({
      title: "Yesterday's views",
      body: 'Your event Kompa Night got 42 views yesterday (+12).',
    })
    expect(dailyViewsCopy(t, { title: 'Kompa Night', views: 42, delta: 0 }).body).toBe('Your event Kompa Night got 42 views yesterday.')
    expect(dailyViewsCopy(t, { title: 'Kompa Night', views: 1, delta: 1 }).body).toBe('Your event Kompa Night got 1 view yesterday.')
    expect(formatDelta(-3)).toBe('−3')
    expect(dailyViewsCopy(dailyViewsText('fr'), { title: 'Soirée', views: 7, delta: -3 }).body).toBe("Votre événement Soirée a eu 7 vues hier (−3).")
  })

  it('obeys the personal opt-out and quiet hours', () => {
    expect(isCategoryEnabled({}, 'organizer_daily_views')).toBe(true)
    expect(isCategoryEnabled({ notify_organizer_daily_views: false }, 'organizer_daily_views')).toBe(false)
    expect(decideSend({ user: { last_seen_country: 'CA' }, category: 'organizer_daily_views', now: new Date('2026-11-28T17:00:00Z') }).send).toBe(true)
    // 06:00 UTC is the middle of the night in Canada.
    expect(decideSend({ user: { last_seen_country: 'CA' }, category: 'organizer_daily_views', now: new Date('2026-11-28T06:00:00Z') }).reason).toBe('quiet_hours')
    expect(decideSend({ user: {}, category: 'organizer_daily_views', sentRecently: true }).reason).toBe('capped')
  })
})
