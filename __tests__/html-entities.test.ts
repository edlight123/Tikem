/**
 * @jest-environment node
 *
 * TestFlight 2026-11-27: an imported title read "Virtual Ladies&#8217; Dua
 * Nudba". Entities are decoded at import
 * (link import, Eventbrite) and again where text is shown.
 */
import { decodeEntities, decodeEventText, entityFixes, hasEntities } from '@/lib/text/entities'
import * as appEntities from '@/mobile/lib/entities'
import { parseImportedEvents } from '@/lib/import/event-page'
import { mapEventbriteEvent } from '@/lib/import/eventbrite'

describe('decodeEntities', () => {
  it('numeric, hex and named', () => {
    expect(decodeEntities('Virtual Ladies&#8217; Dua Nudba')).toBe('Virtual Ladies’ Dua Nudba')
    expect(decodeEntities('Ladies&#x2019; night')).toBe('Ladies’ night')
    expect(decodeEntities('Fish &amp; Chips &ndash; &quot;Eid&quot; &hellip;')).toBe('Fish & Chips – "Eid" …')
    expect(decodeEntities('Caf&eacute; &Eacute;t&eacute;')).toBe('Café Été')
    expect(decodeEntities('A&nbsp;B')).toBe('A B')
  })

  it('double-encoded text, once more', () => {
    expect(decodeEntities('Ladies&amp;#8217; night')).toBe('Ladies’ night')
  })

  it('leaves plain text, unknown names and control characters alone', () => {
    expect(decodeEntities('Q&A night')).toBe('Q&A night')
    expect(decodeEntities('&bogus; stays')).toBe('&bogus; stays')
    expect(decodeEntities('bad &#0; and &#xD800;')).toBe('bad &#0; and &#xD800;')
    expect(decodeEntities('no entities')).toBe('no entities')
  })

  it('the app twin agrees', () => {
    for (const s of ['Ladies&#8217;', '&amp;#8217;', 'Caf&eacute;', 'Q&A', '&#x1F54C; Masjid']) {
      expect(appEntities.decodeEntities(s)).toBe(decodeEntities(s))
    }
  })

  it('an event: only text fields, a new object only when something changed', () => {
    const e = { id: 'x', title: 'Ladies&#8217;', description: 'Tea &amp; talk', venue_name: 'Hall', price: 3 }
    expect(decodeEventText(e)).toEqual({ id: 'x', title: 'Ladies’', description: 'Tea & talk', venue_name: 'Hall', price: 3 })
    const clean = { title: 'Plain' }
    expect(decodeEventText(clean)).toBe(clean)
    expect(hasEntities('Ladies&#8217;')).toBe(true)
    expect(hasEntities('Q&A')).toBe(false)
    expect(entityFixes({ title: 'Ladies&#8217;', description: 'fine', organizer_name: 'Brothers &amp; Sisters' })).toEqual({
      title: 'Ladies’',
      organizer_name: 'Brothers & Sisters',
    })
  })
})

describe('importers decode', () => {
  it('schema.org JSON-LD on a page', () => {
    const html = `<script type="application/ld+json">${JSON.stringify({
      '@type': 'Event',
      name: 'Brothers&#8217; Night',
      startDate: '2026-12-01T19:00:00-05:00',
      url: 'https://example.org/e/1',
    })}</script>`
    expect(parseImportedEvents(html, 'https://example.org/e/1')[0]?.title).toBe('Brothers’ Night')
  })

  it('Eventbrite', () => {
    const d = mapEventbriteEvent({ id: '1', name: { text: 'Fish &amp; Chips Night' }, start: { utc: '2026-12-01T19:00:00Z' } })
    expect(d?.title).toBe('Fish & Chips Night')
  })
})
