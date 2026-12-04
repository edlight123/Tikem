import { Fragment, type ReactNode } from 'react'
import { parseRichText, type RichSpan } from '@/lib/richText'

/**
 * An event description with its light formatting (**bold**, *italic*, "- "
 * bullets, "1. " numbers; lib/richText). Everything renders as React text
 * nodes, never HTML, so organizer text cannot inject markup.
 */
// Web addresses in a description become links (organizer feedback in Tikra,
// 2026-12-03: a "Register here" link printed as plain text). Only http(s) and
// "www." are linked; trailing punctuation stays text ("…/aerials." keeps the dot).
const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi
const TRAILING = /[.,;:!?)\]}'"»]+$/

function Linkified({ text }: { text: string }) {
  const out: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0
    let url = m[0]
    const trail = url.match(TRAILING)?.[0] || ''
    if (trail) url = url.slice(0, -trail.length)
    if (!url) continue
    if (start > last) out.push(text.slice(last, start))
    const href = /^https?:\/\//i.test(url) ? url : `https://${url}`
    out.push(
      <a
        key={start}
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow ugc"
        // Quiet: the text's own colour, underlined (premium-quiet UI; teal is
        // kept for verified/live/focus).
        className="break-words underline decoration-fg-subtle underline-offset-2 transition-colors hover:decoration-fg"
      >
        {url}
      </a>,
    )
    last = start + url.length
  }
  if (!out.length) return <>{text}</>
  if (last < text.length) out.push(text.slice(last))
  return <>{out}</>
}

function Spans({ spans }: { spans: RichSpan[] }) {
  return (
    <>
      {spans.map((s, i) => {
        let node: ReactNode = <Linkified text={s.text} />
        if (s.italic) node = <em>{node}</em>
        if (s.bold) node = <strong className="font-semibold">{node}</strong>
        return <Fragment key={i}>{node}</Fragment>
      })}
    </>
  )
}

export default function RichText({ text, className }: { text: unknown; className?: string }) {
  const blocks = parseRichText(text)
  if (!blocks.length) return null
  return (
    <div className={className} dir="auto">
      {blocks.map((b, i) => {
        const gap = i === 0 ? '' : 'mt-3'
        if (b.type === 'paragraph') {
          return (
            <p key={i} className={gap}>
              {b.lines.map((line, j) => (
                <Fragment key={j}>
                  {j > 0 && <br />}
                  <Spans spans={line} />
                </Fragment>
              ))}
            </p>
          )
        }
        if (b.type === 'bullets') {
          return (
            <ul key={i} className={`${gap} list-disc space-y-1 ps-5`}>
              {b.items.map((it, j) => (
                <li key={j}>
                  <Spans spans={it} />
                </li>
              ))}
            </ul>
          )
        }
        return (
          <ol key={i} start={b.start} className={`${gap} list-decimal space-y-1 ps-5`}>
            {b.items.map((it, j) => (
              <li key={j}>
                <Spans spans={it} />
              </li>
            ))}
          </ol>
        )
      })}
    </div>
  )
}
