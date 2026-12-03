/**
 * The event composer's small controls, shared by its sections that live in
 * their own files (RefundCapacityFields, RegistrationQuestionsEditor), so a
 * section added later reads like the rest of the composer instead of growing
 * its own, bigger, chips and fields.
 *
 * Chips: 30px of INK, `rounded`, with a 44px touch target from an ::after that
 * reaches 7px past the top and bottom (owner, twice: 44px-tall chips were
 * "pills way too big"). On is the white fill; off is a fill too, never a ring.
 */
export const COMPOSER_CHIP_ON = 'bg-inverse text-on-inverse'
export const COMPOSER_CHIP_OFF = 'bg-surface text-fg-muted hover:bg-surface-high hover:text-fg'

export const composerChipCls = (on: boolean) =>
  [
    'relative inline-flex items-center rounded px-2.5 py-1.5',
    'text-meta leading-[18px] font-medium transition-colors',
    "after:absolute after:inset-x-0 after:-inset-y-[7px] after:content-['']",
    on ? COMPOSER_CHIP_ON : COMPOSER_CHIP_OFF,
  ].join(' ')

/** A small inline field (a number inside a sentence: "50 % back until 24 hours"). */
export const COMPOSER_INSET =
  'rounded bg-surface px-2.5 py-1.5 text-sm text-fg [color-scheme:dark] transition-colors focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50'

/** A quiet "+ Add …" action, chip-sized. */
export const COMPOSER_ADD_BTN =
  "relative inline-flex items-center gap-1.5 rounded bg-surface px-2.5 py-1.5 text-meta leading-[18px] font-medium text-fg-muted transition-colors hover:bg-surface-high hover:text-fg disabled:opacity-40 after:absolute after:inset-x-0 after:-inset-y-[7px] after:content-['']"
