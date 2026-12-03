/**
 * The sign-in / sign-up backdrop photos: happy groups of people, the SAME set
 * the app shows behind its login (mobile/lib/artLibrary AUTH_PHOTOS, files in
 * mobile/assets/photos/auth). The web serves byte-identical copies from
 * public/art/auth-photos; __tests__/auth-photos.test.ts keeps the two in step.
 *
 * Cut at 1290x1740 with the faces in the upper part, because on phones the
 * photo fills only the top of the screen and fades into the canvas behind the
 * form. Source: Unsplash (free licence), credits in lib/photoCredits.
 * Real people only (owner 2026-11-24): never landmarks, scenery or objects.
 */
export type AuthPhoto = { key: string; src: string; alt: string }

// prettier-ignore
export const AUTH_PHOTOS: readonly AuthPhoto[] = [
  { key: 'friends',  src: '/art/auth-photos/friends.jpg',  alt: 'Four friends laughing together in front of a mural' },
  { key: 'confetti', src: '/art/auth-photos/confetti.jpg', alt: 'Friends celebrating under confetti at a party' },
  { key: 'dinner',   src: '/art/auth-photos/dinner.jpg',   alt: 'Friends laughing around a dinner table' },
  { key: 'party',    src: '/art/auth-photos/party.jpg',    alt: 'Women dancing and singing at a packed party' },
  { key: 'dune',     src: '/art/auth-photos/dune.jpg',     alt: 'A group of friends cheering on a dune under a blue sky' },
]
