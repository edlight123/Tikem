/**
 * Profile tab reorganisation (ported from Tikra dcfbbd52 + 2b26914b; owner
 * 2026-12-03: "on tikra app for the profile page we moved a lot of options to
 * a gear icon, can you do that as well for tikem"):
 *  - Messages near the top, with a red unread badge;
 *  - every preference (sound, accessibility, notifications, language,
 *    privacy, account, legal) behind the gear, on SettingsScreen.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { profileMenuSections } from '../mobile/lib/profileMenu'
import { unreadA11yLabel, unreadBadgeLabel } from '../mobile/lib/unreadBadge'
import en from '../mobile/locales/en'
import fr from '../mobile/locales/fr'
import ht from '../mobile/locales/ht'

const read = (f: string) => readFileSync(join(__dirname, '..', 'mobile', f), 'utf8')

describe('unread badge', () => {
  it('shows nothing at zero or for a bad count', () => {
    for (const n of [0, -1, NaN, undefined, null, 0.4]) expect(unreadBadgeLabel(n as any)).toBeNull()
  })

  it('shows the count up to 9, then 9+', () => {
    expect(unreadBadgeLabel(1)).toBe('1')
    expect(unreadBadgeLabel(9)).toBe('9')
    expect(unreadBadgeLabel(10)).toBe('9+')
    expect(unreadBadgeLabel(250)).toBe('9+')
  })

  it('names the count for screen readers', () => {
    expect(unreadA11yLabel('Messages', 0)).toBe('Messages')
    expect(unreadA11yLabel('Messages', 3)).toBe('Messages, 3')
    expect(unreadA11yLabel('Messages', 12)).toBe('Messages, 12')
  })

  it('reads one shared count (lib/attendeeUnread) on Profile and the Profile tab', () => {
    expect(read('screens/ProfileScreen.tsx')).toMatch(/<UnreadBadge count=\{unreadMessages\}/)
    expect(read('navigation/AppNavigator.tsx')).toMatch(/name: 'Profile'[^\n]*dot: unreadReplies > 0/)
    for (const f of ['screens/ProfileScreen.tsx', 'navigation/AppNavigator.tsx', 'components/MessagesButton.tsx']) {
      expect(read(f)).toMatch(/useAttendeeUnread\(/)
    }
  })

  it('is red', () => {
    expect(read('components/UnreadBadge.tsx')).toMatch(/backgroundColor: T\.red/)
  })
})

describe('Profile menu structure', () => {
  const sections = profileMenuSections()
  const all = sections.flatMap((s) => s.rows)

  it('leads with Messages in the first section', () => {
    expect(sections[0].key).toBe('activity')
    expect(sections[0].rows[0]).toBe('messages')
  })

  it('has no Settings row: Settings is the gear at the top right of Profile', () => {
    expect(all as string[]).not.toContain('settings')
    expect(read('screens/ProfileScreen.tsx')).toMatch(/navigate\('Settings'/)
    expect(read('screens/ProfileScreen.tsx')).toMatch(/<SettingsIcon /)
    // Header is edit · notifications · gear, as on Tikra: Messages is the
    // first activity row (with its badge), not a header icon too.
    expect(read('screens/ProfileScreen.tsx')).not.toMatch(/MessagesButton/)
  })

  it('keeps the everyday rows on the first page', () => {
    for (const r of ['messages', 'favorites', 'friends', 'shareEvent', 'myShares', 'host', 'help', 'guides'] as const) {
      expect(all).toContain(r)
    }
  })

  it('renders the activity group right under the stats, before the rest of the page', () => {
    const src = read('screens/ProfileScreen.tsx')
    const stats = src.indexOf('styles.statsRow}')
    const activity = src.indexOf("menuGroup('activity'")
    expect(stats).toBeGreaterThan(0)
    expect(activity).toBeGreaterThan(stats)
    for (const later of ['profile.viewAs', 'FindFriendsCard variant', 'profile.postersTitle', "menuGroup('more'"]) {
      expect(src.indexOf(later)).toBeGreaterThan(activity)
    }
  })

  it('moved every preference off Profile and onto Settings', () => {
    const profile = read('screens/ProfileScreen.tsx')
    const settings = read('screens/SettingsScreen.tsx')
    const moved = [
      "navigate('NotificationSettings'",
      "navigate('AccessibilitySettings'",
      "navigate('PhotoCredits'",
      'profile.sound.autoplay',
      'profile.sound.trailers',
      'profile.social.profileVisibility',
      'profile.social.attendanceTitle',
      'profile.social.discoverable',
      'profile.social.suggestable',
      'setLanguage(',
      'auth.phone.link.row',
      'PhoneLinkSheet',
      'profile.terms',
      "slug: 'privacy'",
      'profile.refundPolicy',
      'profile.instagram',
      'profile.builtBy',
      'DeleteAccountSheet',
      'profile.deleteAccount.row',
    ]
    for (const m of moved) {
      expect(profile).not.toContain(m)
      expect(settings).toContain(m)
    }
    // Edit profile: the pencil on Profile, and a row in Settings > Account.
    expect(profile).toContain("t('profile.editProfile')")
    expect(settings).toContain("navigate('EditProfile'")
    // Sign out: inside Settings, and still at the foot of Profile.
    expect(settings).toContain("t('profile.signOut')")
    expect(profile).toContain("t('profile.signOut')")
  })

  it('registers the Settings screen, its deep link and its sign-in gate', () => {
    expect(read('navigation/AppNavigator.tsx')).toMatch(/<Stack\.Screen name="Settings" component=\{SettingsScreen\}/)
    expect(read('navigation/linkingConfig.ts')).toMatch(/Settings: 'settings'/)
    expect(read('navigation/guestRoutes.ts')).toMatch(/'Settings',/)
  })

  it('has its section titles in English, French and Kreyòl', () => {
    const keys = ['account', 'notificationsSound', 'privacySafety', 'accessibilityDisplay', 'languageRegion', 'legalAbout']
    for (const k of keys) {
      for (const l of [en, fr, ht] as any[]) expect(typeof l.settingsScreen[k]).toBe('string')
    }
    expect((fr as any).settingsScreen.notificationsSound).toBe('Notifications et son')
    expect((ht as any).settingsScreen.account).toBe('Kont')
  })
})
