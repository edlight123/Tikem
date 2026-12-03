/**
 * "Cannot start in the past" is only for a new or moved start (Tikra 04c06244):
 * editing a past event's poster or words is never blocked by its date.
 */
import { readFileSync } from 'fs'
import { join } from 'path'
import { startMovedIntoPast } from '../mobile/lib/startInPast'

const START = new Date('2027-03-01T19:00:00Z').getTime()
const BEFORE = new Date('2027-02-15T12:00:00Z').getTime()
const AFTER = new Date('2027-03-10T12:00:00Z').getTime()

describe('startMovedIntoPast', () => {
  it.each<[string, number, number | undefined, number | null, boolean]>([
    ['creating in the past', START, AFTER, null, true],
    ['creating in the future', START, BEFORE, null, false],
    ['editing a past event, start unchanged', START, AFTER, START, false],
    ['editing, start rebuilt within a minute', START, AFTER, START + 30_000, false],
    ['editing a past event, start moved within the past', START, AFTER, new Date('2027-02-01T19:00:00Z').getTime(), true],
    ['editing, start moved into the past from the future', START, AFTER, new Date('2027-06-01T19:00:00Z').getTime(), true],
    ['editing, start moved but still ahead', START, BEFORE, new Date('2027-02-01T19:00:00Z').getTime(), false],
    ['no clock given: no past check', START, undefined, null, false],
  ])('%s', (_name, start, now, saved, expected) => {
    expect(startMovedIntoPast(start, now, saved)).toBe(expected)
  })

  it('the app composer passes the saved start when editing', () => {
    const app = readFileSync(join(__dirname, '..', 'mobile/screens/organizer/CreateEventFlowRefactored.tsx'), 'utf8')
    expect(app).toContain('startMovedIntoPast(start.getTime(), Date.now(), isEditMode ? savedStartRef.current : null)')
    expect(app).not.toMatch(/if \(start < now\)/)
  })
})
