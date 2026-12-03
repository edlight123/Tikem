/**
 * POST /api/organizer/statements/link  { month: 'YYYY-MM', format: 'csv'|'pdf'|'xlsx', lang?: 'en'|'fr' }
 *
 * For the app: a short-lived signed URL to the acting org's monthly statement,
 * which the app opens in the system browser (it has no file-system module to
 * save a fetched file). Same finance-view gate as GET /api/organizer/statements;
 * the link is bound to ctx.orgId and the caller's uid (lib/statements/link.ts)
 * and the download route re-checks access.
 */
import { NextResponse } from 'next/server'
import { requireFinanceView } from '@/lib/organizer/context'
import { monthRange } from '@/lib/statements/monthly'
import { exportLang } from '@/lib/exports/labels'
import { isStatementFormat } from '@/lib/statements/file'
import { STATEMENT_LINK_TTL_SECONDS, createStatementToken, statementLinkSecret } from '@/lib/statements/link'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const gate = await requireFinanceView()
  if (!gate.ok) return gate.response
  const ctx = gate.value

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const month = String(body?.month || '')
  if (!monthRange(month)) return NextResponse.json({ error: 'month must be YYYY-MM, not in the future', code: 'bad_month' }, { status: 400 })
  const format = String(body?.format || 'pdf').toLowerCase()
  if (!isStatementFormat(format)) return NextResponse.json({ error: 'format must be csv, pdf or xlsx', code: 'bad_format' }, { status: 400 })
  const lang = exportLang(typeof body?.lang === 'string' ? body.lang : null)

  const secret = statementLinkSecret()
  if (!secret) return NextResponse.json({ error: 'Statement links are not configured', code: 'links_unavailable' }, { status: 503 })

  const token = createStatementToken({ orgId: ctx.orgId, userId: ctx.user.id, month, format, lang }, secret)
  const origin = new URL(request.url).origin
  return NextResponse.json(
    {
      url: `${origin}/api/organizer/statements/file?t=${encodeURIComponent(token)}`,
      expiresIn: STATEMENT_LINK_TTL_SECONDS,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
