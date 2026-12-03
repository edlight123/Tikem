/**
 * "Does tikèm do waitlists?" ... "I don't see where?" (Stephanie, 2026-11-26).
 * The waitlist was only inside each ticket's collapsed options. Both composers
 * now show a "Waitlist when sold out" switch in the Tickets section, right
 * under the tickets, with one line of help, setting it for every ticket.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8')
const LANGS = ['en', 'fr', 'ht']

describe('the waitlist switch is in plain sight', () => {
  it('web: after "Add ticket type", outside the collapsed ticket options, for every ticket', () => {
    const src = read('app/organizer/events/EventComposer.tsx')
    const add = src.indexOf("<Plus className=\"h-4 w-4\" /> {t('composer.addTicketType'")
    const sw = src.indexOf("t('composer.waitlistAllHint'")
    const fee = src.indexOf('{/* WHO PAYS THE SERVICE FEE')
    expect(add).toBeGreaterThan(-1)
    expect(sw).toBeGreaterThan(add)
    expect(sw).toBeLessThan(fee)
    expect(src).toContain('setTiers((prev) => prev.map((tr) => ({ ...tr, waitlist: v })))')
  })

  it('app: after "Add ticket type", outside the collapsed ticket options, for every ticket', () => {
    const src = read('mobile/screens/organizer/CreateEventFlowRefactored.tsx')
    const add = src.indexOf("t('organizerCreateEventFlow.canvas.addTicketType')}</Text>\n                  </TouchableOpacity>")
    const sw = src.indexOf("t('organizerCreateEventFlow.canvas.waitlistAllHint')")
    expect(add).toBeGreaterThan(-1)
    expect(sw).toBeGreaterThan(add)
    expect(sw - add).toBeLessThan(1500)
    expect(src).toContain('ticket_tiers: eventDraft.ticket_tiers.map((tier) => ({ ...tier, waitlist: v }))')
  })

  it.each(LANGS)('%s has the label and the help line on web and in the app', (lang) => {
    const web = JSON.parse(read(`public/locales/${lang}/common.json`)).composer
    expect(web.tier.waitlist).toBeTruthy()
    expect(web.waitlistAllHint).toBeTruthy()
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const app = require(`../mobile/locales/${lang}`).default.organizerCreateEventFlow.canvas
    expect(app.tierOptions.waitlist).toBeTruthy()
    expect(app.waitlistAllHint).toBeTruthy()
  })
})
