/**
 * Reading firestore.rules' event update rule in static tests. A server-only
 * field is "fixed on update" either by its own `get(k, d) == resource.data.get(k, d)`
 * pair, or by being listed in serverOnlyEventFieldsKept() (one doc diff for
 * all of them, which keeps the rule under Firestore's 1000-expression limit;
 * the behaviour is checked against the emulator by
 * scripts/rules-emulator/event-update.mjs).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export const firestoreRules = readFileSync(join(__dirname, '..', '..', 'firestore.rules'), 'utf8')

/** The events update rule's source. */
export function eventUpdateRule(rules: string = firestoreRules): string {
  const ev = rules.slice(rules.indexOf('match /events/{eventId}'), rules.indexOf('match /members/{memberId}'))
  return ev.slice(ev.indexOf('allow update'), ev.indexOf('allow delete'))
}

/** The fields serverOnlyEventFieldsKept() keeps as they are. */
export function serverOnlyEventFields(rules: string = firestoreRules): string[] {
  const start = rules.indexOf('function serverOnlyEventFieldsKept()')
  if (start < 0) return []
  const body = rules.slice(start, rules.indexOf(']);', start))
  return [...body.replace(/\/\/[^\n]*/g, '').matchAll(/'([a-z_A-Z]+)'/g)].map((m) => m[1])
}

/** Does a client update leave this field exactly as it is? */
export function eventUpdateKeeps(field: string, rules: string = firestoreRules): boolean {
  const update = eventUpdateRule(rules)
  if (new RegExp(`request\\.resource\\.data\\.get\\('${field}', [^)]*\\) == resource\\.data\\.get\\('${field}'`).test(update)) return true
  return update.includes('serverOnlyEventFieldsKept()') && serverOnlyEventFields(rules).includes(field)
}
