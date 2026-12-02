import fs from 'fs'
import path from 'path'
import en from '../mobile/locales/en'
import fr from '../mobile/locales/fr'
import ht from '../mobile/locales/ht'

/**
 * Parity between the locale files is not enough: a key that NO file defines
 * (dateTimeField.done, addOns.editor.info) is "identical" in all three and still
 * renders as its raw path on the phone. So read the app's source, collect every
 * literal t('a.b') / t(`${K}.b`) call and require it to exist in every language.
 */
const root = path.resolve(__dirname, '../mobile')
const get = (o: any, k: string) => k.split('.').reduce((a, p) => (a && typeof a === 'object' ? a[p] : undefined), o)

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'locales', 'ios', 'android'].includes(e.name) || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) sourceFiles(p, out)
    else if (/\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

test('every literal translation key used in the app exists in en, fr and ht', () => {
  const missing: string[] = []
  for (const file of sourceFiles(root)) {
    const src = fs.readFileSync(file, 'utf8')
    const prefixes: Record<string, string> = {}
    for (const m of src.matchAll(/const (\w+)\s*=\s*'([\w.]+)'\s*;/g)) prefixes[m[1]] = m[2]
    for (const m of src.matchAll(/\bt\(\s*(?:'([\w.]+)'|`\$\{(\w+)\}\.([\w.]+)`)/g)) {
      const key = m[1] || (prefixes[m[2]] ? `${prefixes[m[2]]}.${m[3]}` : '')
      if (!key) continue
      for (const [name, locale] of [['en', en], ['fr', fr], ['ht', ht]] as const) {
        if (typeof get(locale, key) !== 'string') missing.push(`${key} [${name}] ${path.relative(root, file)}`)
      }
    }
  }
  expect(missing).toEqual([])
})
