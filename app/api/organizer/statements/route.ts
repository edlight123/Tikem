/**
 * GET /api/organizer/statements?month=YYYY-MM&format=csv|pdf|xlsx&lang=en|fr
 *
 * The acting organization's monthly statement (sales, Tikèm fees, refunds,
 * payouts). Finance-view gate (owner, or a team admin with the finance grant);
 * scoped by ctx.orgId, never the caller's uid. See lib/statements/monthly.ts.
 * The file is built by lib/statements/file.ts, shared with the app's
 * signed-link download (./link and ./file).
 */
import { NextResponse } from 'next/server'
import { requireFinanceView } from '@/lib/organizer/context'
import { monthRange } from '@/lib/statements/monthly'
import { exportLang } from '@/lib/exports/labels'
import { isStatementFormat, statementFileResponse } from '@/lib/statements/file'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: Request) {
  const gate = await requireFinanceView()
  if (!gate.ok) return gate.response
  const ctx = gate.value
  const url = new URL(request.url)
  const month = String(url.searchParams.get('month') || '')
  const range = monthRange(month)
  if (!range) return NextResponse.json({ error: 'month must be YYYY-MM, not in the future', code: 'bad_month' }, { status: 400 })
  const format = String(url.searchParams.get('format') || 'csv').toLowerCase()
  if (!isStatementFormat(format)) return NextResponse.json({ error: 'format must be csv, pdf or xlsx', code: 'bad_format' }, { status: 400 })
  const lang = exportLang(url.searchParams.get('lang'))

  return statementFileResponse({ orgId: ctx.orgId, month, range, format, lang })
}
