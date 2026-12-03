/**
 * The Profile tab's rows, as data (ported from Tikra dcfbbd52 + 2b26914b;
 * owner 2026-12-03: "on tikra app for the profile page we moved a lot of
 * options to a gear icon, can you do that as well for tikem").
 *
 * The first section is what people use most, Messages first. Everything that
 * is a preference (notifications, sound, accessibility, language, privacy,
 * account, legal) lives behind the gear at the top right of Profile, on
 * SettingsScreen; there is no Settings row.
 *
 * To add a row: add its id here, then its case in ProfileScreen's `menuRow`.
 * __tests__/mobile-profile-menu.test.ts pins the shape.
 */
export type ProfileMenuRowId =
  | 'messages'
  | 'favorites'
  | 'friends'
  | 'shareEvent'
  | 'myShares'
  | 'host'
  | 'help'
  | 'guides';

export type ProfileMenuSection = { key: 'activity' | 'tools' | 'more'; rows: ProfileMenuRowId[] };

export function profileMenuSections(): ProfileMenuSection[] {
  return [
    {
      key: 'activity',
      rows: [
        'messages',
        'favorites',
        'friends',
        // Seen a flyer for an event that is not on Tikèm? Share it (lib/community),
        // then follow what happened to it.
        'shareEvent',
        'myShares',
      ],
    },
    // Create an event (organizers) or "Host events on Tikèm" (everyone else).
    { key: 'tools', rows: ['host'] },
    { key: 'more', rows: ['help', 'guides'] },
  ];
}
