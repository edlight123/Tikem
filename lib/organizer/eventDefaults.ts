/**
 * An organization's event defaults (organizers/{orgId}.default_*): the values
 * the website's Settings > Defaults form edits and the choices it offers. One
 * place for both the form (app/organizer/settings/defaults/DefaultsForm.tsx)
 * and GET /api/organizer/settings/defaults, which hands the same choices to the
 * app's Organizer Settings screen so the two never drift.
 */
import { LOCATION_CONFIG } from '@/lib/filters/config'

export const EVENT_DEFAULT_CATEGORIES = [
  'Music', 'Arts & Culture', 'Sports', 'Food & Drink', 'Business',
  'Education', 'Charity', 'Community', 'Family', 'Technology',
] as const

export const EVENT_DEFAULT_TIMEZONES = [
  { value: 'America/Port-au-Prince', label: 'Haiti Time (EST)' },
  { value: 'America/New_York', label: 'Eastern Time (ET)' },
  { value: 'America/Chicago', label: 'Central Time (CT)' },
  { value: 'America/Denver', label: 'Mountain Time (MT)' },
  { value: 'America/Los_Angeles', label: 'Pacific Time (PT)' },
] as const

export const EVENT_DEFAULT_CURRENCIES = [
  { value: 'HTG', label: 'Haitian Gourde (HTG)', symbol: 'G' },
  { value: 'USD', label: 'US Dollar (USD)', symbol: '$' },
] as const

export interface EventDefaults {
  default_city: string
  default_country: string
  default_timezone: string
  default_currency: string
  default_categories: string[]
}

export interface EventDefaultOptions {
  countries: { code: string; name: string; cities: string[] }[]
  timezones: { value: string; label: string }[]
  currencies: { value: string; label: string }[]
  categories: string[]
}

/** The stored defaults with the form's fallbacks (Haiti first). */
export function readEventDefaults(d: Record<string, any> | null | undefined): EventDefaults {
  const o = d || {}
  return {
    default_city: typeof o.default_city === 'string' ? o.default_city : '',
    default_country: typeof o.default_country === 'string' && o.default_country ? o.default_country : 'HT',
    default_timezone: typeof o.default_timezone === 'string' && o.default_timezone ? o.default_timezone : 'America/Port-au-Prince',
    default_currency: typeof o.default_currency === 'string' && o.default_currency ? o.default_currency : 'HTG',
    default_categories: Array.isArray(o.default_categories)
      ? o.default_categories.filter((c: unknown): c is string => typeof c === 'string')
      : [],
  }
}

export function eventDefaultOptions(): EventDefaultOptions {
  return {
    countries: Object.values(LOCATION_CONFIG).map((c) => ({ code: c.code, name: c.name, cities: Object.keys(c.cities || {}) })),
    timezones: EVENT_DEFAULT_TIMEZONES.map((z) => ({ value: z.value, label: z.label })),
    currencies: EVENT_DEFAULT_CURRENCIES.map((c) => ({ value: c.value, label: c.label })),
    categories: [...EVENT_DEFAULT_CATEGORIES],
  }
}
