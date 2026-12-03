/**
 * Organizer settings > Event defaults: the acting org's default country, city,
 * time zone, currency and categories, as on the website
 * (app/organizer/settings/defaults). Read and written through the same API
 * (GET/PUT /api/organizer/settings/defaults, gated manage_settings
 * server-side). The choices (countries and their cities, time zones,
 * currencies, categories) come from the server too, from the list the website's
 * form uses (lib/organizer/eventDefaults.ts), so the app never drifts from it.
 */
import { backendJson } from './backend';

export interface OrgDefaults {
  default_city: string;
  default_country: string;
  default_timezone: string;
  default_currency: string;
  default_categories: string[];
}

export interface OrgDefaultOptions {
  countries: { code: string; name: string; cities: string[] }[];
  timezones: { value: string; label: string }[];
  currencies: { value: string; label: string }[];
  categories: string[];
}

/** Used only if an older server answers without options. */
const FALLBACK_OPTIONS: OrgDefaultOptions = {
  countries: [{ code: 'HT', name: 'Haiti', cities: [] }],
  timezones: [{ value: 'America/Port-au-Prince', label: 'Haiti Time (EST)' }],
  currencies: [
    { value: 'HTG', label: 'Haitian Gourde (HTG)' },
    { value: 'USD', label: 'US Dollar (USD)' },
  ],
  categories: [],
};

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v ? v : fallback);

/** A server answer made safe to edit, with the website form's fallbacks (Haiti first). */
export function normalizeOrgDefaults(raw: any): { values: OrgDefaults; options: OrgDefaultOptions } {
  const o = raw?.options;
  const options: OrgDefaultOptions =
    o && Array.isArray(o.countries) && Array.isArray(o.timezones) && Array.isArray(o.currencies)
      ? {
          countries: o.countries
            .filter((c: any) => c && typeof c.code === 'string')
            .map((c: any) => ({
              code: c.code,
              name: str(c.name, c.code),
              cities: Array.isArray(c.cities) ? c.cities.filter((x: unknown) => typeof x === 'string') : [],
            })),
          timezones: o.timezones.filter((z: any) => z && typeof z.value === 'string'),
          currencies: o.currencies.filter((c: any) => c && typeof c.value === 'string'),
          categories: Array.isArray(o.categories) ? o.categories.filter((c: unknown) => typeof c === 'string') : [],
        }
      : FALLBACK_OPTIONS;
  return {
    values: {
      default_city: typeof raw?.default_city === 'string' ? raw.default_city : '',
      default_country: str(raw?.default_country, 'HT'),
      default_timezone: str(raw?.default_timezone, 'America/Port-au-Prince'),
      default_currency: str(raw?.default_currency, 'HTG'),
      default_categories: Array.isArray(raw?.default_categories)
        ? raw.default_categories.filter((c: unknown): c is string => typeof c === 'string')
        : [],
    },
    options,
  };
}

export async function loadOrgDefaults(): Promise<{ values: OrgDefaults; options: OrgDefaultOptions }> {
  return normalizeOrgDefaults(await backendJson('/api/organizer/settings/defaults'));
}

export async function saveOrgDefaults(d: OrgDefaults): Promise<void> {
  await backendJson('/api/organizer/settings/defaults', {
    method: 'PUT',
    body: JSON.stringify({
      default_city: d.default_city,
      default_country: d.default_country,
      default_timezone: d.default_timezone,
      default_currency: d.default_currency,
      default_categories: d.default_categories,
    }),
  });
}
