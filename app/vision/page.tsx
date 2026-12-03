import Link from 'next/link'
import Image from 'next/image'
import type { Metadata } from 'next'
import { cookies, headers } from 'next/headers'
import { getCurrentUser } from '@/lib/auth'
import { isAdmin } from '@/lib/admin'
import Navbar from '@/components/Navbar'
import MobileNavWrapper from '@/components/MobileNavWrapper'
import Reveal from '@/components/ui/Reveal'

export const metadata: Metadata = {
  title: 'Vision | Tikèm',
  description:
    'Tikèm is the ticketing platform for Haitian culture, at home and across the diaspora: Haiti, the United States, Canada and France.',
}

export const dynamic = 'force-dynamic'

// Server component, so no react-i18next hooks. Resolve the reader's language
// the way app/layout.tsx does and read from a local dictionary, matching how
// app/platform/page.tsx handles its own copy.
type Lng = 'en' | 'fr' | 'ht'
async function resolveLanguage(): Promise<Lng> {
  const supported = ['en', 'fr', 'ht'] as const
  const fromCookie = (await cookies()).get('i18nextLng')?.value?.slice(0, 2)
  if (supported.includes(fromCookie as any)) return fromCookie as Lng
  const accept = (await headers()).get('accept-language') || ''
  for (const part of accept.split(',')) {
    const code = part.trim().slice(0, 2).toLowerCase()
    if (supported.includes(code as any)) return code as Lng
  }
  return 'en'
}

// The page reads global from the first screen (owner, 2026-12-03: "too
// focused on haiti … it should be also diaspora and everything"). Haiti stays
// the heart, but the claim is a platform for the culture wherever it lives.
// Every fact here is a shipped one: four paid markets (HT, US, CA, FR) with a
// fee per market, card / Apple Pay / Google Pay everywhere and MonCash in
// Haiti, three languages. No invented numbers, partners or cities.

/**
 * The photographs. People only, real and credited (lib/photoCredits.ts, keys
 * in the comment), copied from the app's photo library. A place is named only
 * where the photo's source says where it was taken.
 */
const PHOTOS = [
  { src: '/art/vision/konpa-montreal.jpg', tag: 'konpa', place: 'Montréal', alt: 'Tabou Combo on stage in Montréal' }, // photo-montreal
  { src: '/art/vision/kanaval-pap.jpg', tag: 'kanaval', place: 'Port-au-Prince', alt: 'Dancers in costume at the Port-au-Prince carnival' }, // photo-kilti-pap
  { src: '/art/vision/zanmi.jpg', tag: 'fèt', place: null, alt: 'Four friends laughing together in front of a mural' }, // photo-lavi-friends
  { src: '/art/vision/mizik.jpg', tag: 'mizik', place: null, alt: 'A saxophonist playing among Haitian flags' }, // photo-mizik-flag
] as const

type Copy = {
  heroEyebrow: string
  heroTitle1: string
  heroTitle2: string
  heroLead: string
  ctaExplore: string
  ctaCreate: string
  storyHead: string
  storyBody: string[]
  marketsHead: string
  marketsBody: string
  /** The four paid markets, in the order they launched. */
  markets: { country: string; cities: string[]; currency: string }[]
  principlesEyebrow: string
  /** Each leads with its Kreyòl name, because that is the point of them. */
  principles: { kreyol: string; gloss: string; body: string }[]
  closingKreyol: string
  closingGloss: string
  closingBody: string
}

const DICT: Record<Lng, Copy> = {
  en: {
    heroEyebrow: 'Our vision',
    heroTitle1: 'The culture,',
    heroTitle2: 'everywhere it lives.',
    heroLead:
      'Tickets for Haitian nights, at home and across the diaspora. Konpa, kanaval, rara, concerts, parties, community events: from Port-au-Prince to Miami, New York, Montréal and Paris.',
    ctaExplore: 'See what’s on',
    ctaCreate: 'Put on an event',
    storyHead: 'one culture, many cities',
    storyBody: [
      'Haitian culture never stopped at the border. On the same weekend it fills a hall in Montréal, a lawn in Miami, a club in Paris and a street in Pétion-Ville.',
      'Until now each of those nights lived as a flyer in a WhatsApp status, there for a day and then gone. Tikèm puts them in one place, for the people who carry the culture and for anyone who loves it.',
    ],
    marketsHead: 'where it lives',
    marketsBody: 'Selling in four countries, each in its own currency. Anyone, anywhere, can buy a ticket.',
    markets: [
      { country: 'Haiti', cities: ['Port-au-Prince', 'Cap-Haïtien'], currency: 'HTG' },
      { country: 'United States', cities: ['Miami', 'New York', 'Boston'], currency: 'USD' },
      { country: 'Canada', cities: ['Montréal'], currency: 'CAD' },
      { country: 'France', cities: ['Paris'], currency: 'EUR' },
    ],
    principlesEyebrow: 'What we hold to',
    principles: [
      {
        kreyol: 'Lakay se toupatou',
        gloss: 'home is everywhere',
        body: 'A night in Pétion-Ville and a night in Little Haiti belong in the same feed. The diaspora is not a second market. It is the same people and the same music.',
      },
      {
        kreyol: 'Kreyòl se pa yon tradiksyon',
        gloss: 'Kreyòl is not a translation',
        body: 'Every screen, email and ticket in English, French and Kreyòl, from one source. Read it in the language you think in.',
      },
      {
        kreyol: 'Peye jan w peye',
        gloss: 'pay the way you pay',
        body: 'Card, Apple Pay or Google Pay wherever you are, and MonCash in Haiti.',
      },
      {
        kreyol: 'Lajan an se pou òganizatè a',
        gloss: 'the money belongs to the organizer',
        body: 'One published fee for your market, shown before you publish, so you see what you will receive in your own currency.',
      },
    ],
    closingKreyol: 'Nou wè aswè a.',
    closingGloss: 'see you tonight',
    closingBody: 'Wherever you are, whoever you bring.',
  },
  fr: {
    heroEyebrow: 'Notre vision',
    heroTitle1: 'La culture,',
    heroTitle2: 'partout où elle vit.',
    heroLead:
      'Des billets pour les soirées haïtiennes, au pays et dans toute la diaspora. Konpa, kanaval, rara, concerts, fêtes, événements communautaires : de Port-au-Prince à Miami, New York, Montréal et Paris.',
    ctaExplore: 'Voir ce qui se passe',
    ctaCreate: 'Organiser un événement',
    storyHead: 'une culture, plusieurs villes',
    storyBody: [
      'La culture haïtienne ne s’est jamais arrêtée à la frontière. Le même week-end, elle remplit une salle à Montréal, une pelouse à Miami, un club à Paris et une rue à Pétion-Ville.',
      'Jusqu’ici, chacune de ces soirées vivait sous forme d’affiche dans un statut WhatsApp, là un jour puis disparue. Tikèm les réunit en un seul endroit, pour celles et ceux qui portent la culture et pour quiconque l’aime.',
    ],
    marketsHead: 'là où elle vit',
    marketsBody: 'En vente dans quatre pays, chacun dans sa monnaie. N’importe qui, n’importe où, peut acheter un billet.',
    markets: [
      { country: 'Haïti', cities: ['Port-au-Prince', 'Cap-Haïtien'], currency: 'HTG' },
      { country: 'États-Unis', cities: ['Miami', 'New York', 'Boston'], currency: 'USD' },
      { country: 'Canada', cities: ['Montréal'], currency: 'CAD' },
      { country: 'France', cities: ['Paris'], currency: 'EUR' },
    ],
    principlesEyebrow: 'Ce à quoi nous tenons',
    principles: [
      {
        kreyol: 'Lakay se toupatou',
        gloss: 'chez soi, c’est partout',
        body: 'Une soirée à Pétion-Ville et une soirée à Little Haiti ont leur place dans le même fil. La diaspora n’est pas un second marché. C’est le même peuple et la même musique.',
      },
      {
        kreyol: 'Kreyòl se pa yon tradiksyon',
        gloss: 'le kreyòl n’est pas une traduction',
        body: 'Chaque écran, chaque email et chaque billet en anglais, en français et en kreyòl, depuis une seule source. Lisez dans la langue dans laquelle vous pensez.',
      },
      {
        kreyol: 'Peye jan w peye',
        gloss: 'payez comme vous payez',
        body: 'Carte, Apple Pay ou Google Pay où que vous soyez, et MonCash en Haïti.',
      },
      {
        kreyol: 'Lajan an se pou òganizatè a',
        gloss: 'l’argent appartient à l’organisateur',
        body: 'Un tarif publié pour votre marché, affiché avant de publier, pour voir ce que vous recevrez dans votre propre monnaie.',
      },
    ],
    closingKreyol: 'Nou wè aswè a.',
    closingGloss: 'à ce soir',
    closingBody: 'Où que vous soyez, avec qui vous voulez.',
  },
  ht: {
    heroEyebrow: 'Vizyon nou',
    heroTitle1: 'Kilti a,',
    heroTitle2: 'toupatou li ye.',
    heroLead:
      'Tikè pou sware ayisyen, lakay ak nan tout dyaspora a. Konpa, kanaval, rara, konsè, fèt, evènman kominote: depi Pòtoprens rive Miami, New York, Monreyal ak Pari.',
    ctaExplore: 'Gade sa k ap fèt',
    ctaCreate: 'Fè yon evènman',
    storyHead: 'yon sèl kilti, anpil vil',
    storyBody: [
      'Kilti ayisyen pa janm rete sou fwontyè a. Menm wikenn nan, li plen yon sal Monreyal, yon lakou Miami, yon klib Pari ak yon lari Petyonvil.',
      'Jiska kounye a, chak sware sa yo te viv kòm yon afich nan yon estati WhatsApp, la pou yon jou epi l ale. Tikèm mete yo yon sèl kote, pou moun ki pote kilti a ak pou tout moun ki renmen l.',
    ],
    marketsHead: 'kote li ye',
    marketsBody: 'N ap vann nan kat peyi, chak ak pwòp lajan pa l. Nenpòt moun, nenpòt kote, ka achte yon tikè.',
    markets: [
      { country: 'Ayiti', cities: ['Pòtoprens', 'Okap'], currency: 'HTG' },
      { country: 'Etazini', cities: ['Miami', 'New York', 'Boston'], currency: 'USD' },
      { country: 'Kanada', cities: ['Monreyal'], currency: 'CAD' },
      { country: 'Lafrans', cities: ['Pari'], currency: 'EUR' },
    ],
    principlesEyebrow: 'Sa nou kenbe',
    principles: [
      {
        kreyol: 'Lakay se toupatou',
        gloss: 'lakay se toupatou',
        body: 'Yon sware Petyonvil ak yon sware Little Haiti gen plas yo nan menm fil la. Dyaspora a se pa yon dezyèm mache. Se menm pèp la, menm mizik la.',
      },
      {
        kreyol: 'Kreyòl se pa yon tradiksyon',
        gloss: 'kreyòl se pa yon tradiksyon',
        body: 'Chak ekran, chak imel ak chak tikè an anglè, an franse ak an kreyòl, depi yon sèl sous. Li nan lang ou panse a.',
      },
      {
        kreyol: 'Peye jan w peye',
        gloss: 'peye jan w peye',
        body: 'Kat, Apple Pay oswa Google Pay kote w ye a, ak MonCash ann Ayiti.',
      },
      {
        kreyol: 'Lajan an se pou òganizatè a',
        gloss: 'lajan an se pou òganizatè a',
        body: 'Yon sèl frè ki pibliye pou mache w, ou wè l anvan w pibliye, konsa ou konnen sa w ap resevwa nan pwòp lajan w.',
      },
    ],
    closingKreyol: 'Nou wè aswè a.',
    closingGloss: 'n a wè aswè a',
    closingBody: 'Kote w ye, ak moun ou vle.',
  },
}

// 40px buttons on the 4px radius, as on the rest of the site. The secondary
// sits on a fill, not inside a hairline.
const BTN_PRIMARY =
  'inline-flex h-10 items-center rounded bg-inverse px-5 !text-meta font-semibold text-on-inverse outline-none transition-colors hover:bg-inverse-hover focus-visible:ring-2 focus-visible:ring-fg/70'
const BTN_SECONDARY =
  'inline-flex h-10 items-center rounded bg-surface-raised px-5 !text-meta font-medium text-fg outline-none transition-colors hover:bg-surface-high focus-visible:ring-2 focus-visible:ring-fg/70'

const EYEBROW = '!text-eyebrow font-medium uppercase tracking-[0.14em] text-fg-subtle'
const SERIF_HEAD = 'font-display lowercase italic !text-[clamp(26px,3.6vw,38px)] !leading-[1.05] text-fg'

export default async function VisionPage() {
  const lng = await resolveLanguage()
  const c = DICT[lng]
  const user = await getCurrentUser()
  // In Kreyòl the gloss would only repeat the heading, so it is left out.
  const showGloss = lng !== 'ht'

  return (
    <div className="surface-dark min-h-screen pb-mobile-nav">
      <Navbar user={user} isAdmin={isAdmin(((user as any)?.email_verified) ? user?.email : null)} />

      {/* ── Hero. One claim in the sans, then the photographs: the culture in
             more than one city, people first. Teal appears once on the page,
             on the rule under the eyebrow. ── */}
      <section className="mx-auto max-w-6xl px-4 pb-16 pt-14 sm:px-6 sm:pb-24 sm:pt-20 lg:px-8">
        <p className={EYEBROW}>{c.heroEyebrow}</p>
        <span aria-hidden className="mt-3 block h-px w-10 bg-brand-400" />
        <h1 className="mt-6 max-w-4xl font-sans font-bold uppercase !text-[clamp(36px,6.4vw,76px)] !leading-[1.01] tracking-[-0.02em] text-fg">
          {c.heroTitle1}
          <br />
          {c.heroTitle2}
        </h1>
        <p className="mt-6 max-w-[52ch] !text-body !leading-relaxed text-fg-muted sm:!text-lead">{c.heroLead}</p>
        <div className="mt-8 flex flex-wrap items-center gap-2.5">
          <Link href="/discover" className={BTN_PRIMARY}>
            {c.ctaExplore}
          </Link>
          <Link href="/create" className={BTN_SECONDARY}>
            {c.ctaCreate}
          </Link>
        </div>

        <ul className="mt-12 grid grid-cols-2 gap-2 sm:mt-16 sm:gap-3 lg:grid-cols-4">
          {PHOTOS.map((p, i) => (
            <li key={p.src} className={i >= 2 ? 'hidden sm:block' : ''}>
              <figure className="relative aspect-[4/5] overflow-hidden rounded bg-surface">
                <Image
                  src={p.src}
                  alt={p.alt}
                  fill
                  priority={i < 2}
                  sizes="(min-width: 1024px) 280px, (min-width: 640px) 45vw, 50vw"
                  quality={85}
                  className="object-cover"
                />
                <span aria-hidden className="absolute inset-x-0 bottom-0 h-2/5 bg-gradient-to-t from-scrim-strong to-transparent" />
                <figcaption className="absolute inset-x-0 bottom-0 flex flex-col items-start gap-1.5 p-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-2 sm:p-4">
                  <span className="font-display lowercase italic !text-title !leading-none text-fg">{p.tag}</span>
                  {p.place && (
                    <span className="max-w-full truncate !text-eyebrow font-medium uppercase tracking-[0.12em] text-fg-muted">
                      {p.place}
                    </span>
                  )}
                </figcaption>
              </figure>
            </li>
          ))}
        </ul>
      </section>

      {/* ── The story, in two short paragraphs. ── */}
      <Reveal>
        <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
          <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-12">
            <h2 className={SERIF_HEAD}>{c.storyHead}</h2>
            <div className="max-w-[60ch] space-y-4">
              {c.storyBody.map((p, i) => (
                <p key={i} className={`!text-body !leading-relaxed ${i === 0 ? 'text-fg-soft' : 'text-fg-muted'}`}>
                  {p}
                </p>
              ))}
            </div>
          </div>
        </section>
      </Reveal>

      {/* ── Where. The four paid markets, each a filled cell: country,
             cities, currency. Real markets only. ── */}
      <Reveal>
        <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
          <h2 className={SERIF_HEAD}>{c.marketsHead}</h2>
          <p className="mt-3 max-w-[58ch] !text-body !leading-relaxed text-fg-muted">{c.marketsBody}</p>
          <ul className="mt-8 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
            {c.markets.map((m) => (
              <li key={m.currency} className="flex min-h-[124px] flex-col rounded bg-surface p-4 sm:min-h-[148px] sm:p-5">
                <div className="flex items-baseline justify-between gap-2">
                  <p className={EYEBROW}>{m.country}</p>
                  <p className="!text-eyebrow font-medium tabular-nums tracking-[0.12em] text-fg-faint">{m.currency}</p>
                </div>
                <ul className="mt-auto space-y-1 pt-6">
                  {m.cities.map((city) => (
                    <li
                      key={city}
                      className="font-sans !text-[clamp(15px,2vw,22px)] font-bold uppercase !leading-tight tracking-[-0.01em] text-fg"
                    >
                      {city}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </section>
      </Reveal>

      {/* ── The principles. Each leads with its Kreyòl name; the gloss sits
             under it, quieter. No cards: type and space carry it. ── */}
      <Reveal>
        <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
          <p className={EYEBROW}>{c.principlesEyebrow}</p>
          <ol className="mt-8 grid gap-x-12 gap-y-10 md:grid-cols-2">
            {c.principles.map((p, i) => (
              <li key={p.kreyol} className="flex gap-4 sm:gap-6">
                <span aria-hidden className="shrink-0 pt-1 !text-caption tabular-nums text-fg-faint">
                  {String(i + 1).padStart(2, '0')}
                </span>
                <div className="min-w-0">
                  <h3 className="font-sans !text-lead font-bold !leading-tight text-fg sm:!text-title">{p.kreyol}</h3>
                  {showGloss && (
                    <p className="mt-1 font-display lowercase italic !text-body text-fg-subtle">{p.gloss}</p>
                  )}
                  <p className="mt-3 max-w-[48ch] !text-body !leading-relaxed text-fg-muted">{p.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>
      </Reveal>

      {/* ── Close on a photograph and the sign-off the rest of the site uses. ── */}
      <Reveal>
        <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-28 lg:px-8">
          <div className="relative overflow-hidden rounded bg-surface">
            <div className="relative aspect-[4/5] sm:aspect-[16/8]">
              <Image
                src="/art/world-photos/lavi-lannwit.jpg"
                alt=""
                fill
                sizes="(min-width: 1152px) 1104px, 100vw"
                quality={85}
                className="object-cover"
              />
              <span aria-hidden className="absolute inset-0 bg-gradient-to-t from-scrim-strong via-scrim-light to-transparent" />
              <div className="absolute inset-x-0 bottom-0 p-5 sm:p-10">
                <h2 className="font-sans font-bold uppercase !text-[clamp(30px,5vw,56px)] !leading-[1.02] tracking-[-0.02em] text-fg">
                  {c.closingKreyol}
                </h2>
                {showGloss && (
                  <p className="mt-2 font-display lowercase italic !text-lead text-fg-soft">{c.closingGloss}</p>
                )}
                <p className="mt-4 max-w-[44ch] !text-body !leading-relaxed text-fg-soft">{c.closingBody}</p>
                <div className="mt-6 flex flex-wrap items-center gap-2.5">
                  <Link href="/discover" className={BTN_PRIMARY}>
                    {c.ctaExplore}
                  </Link>
                  <Link href="/create" className={BTN_SECONDARY}>
                    {c.ctaCreate}
                  </Link>
                </div>
              </div>
            </div>
          </div>
        </section>
      </Reveal>

      <MobileNavWrapper user={user} isAdmin={isAdmin(((user as any)?.email_verified) ? user?.email : null)} />
    </div>
  )
}
