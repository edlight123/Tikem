/**
 * /vision loading skeleton.
 *
 * Without one, /vision fell through to app/loading.tsx, the HOMEPAGE skeleton,
 * and the reader saw a poster film strip replaced by a different page.
 *
 * The section containers below use the real page's classes (same max-w-6xl,
 * same paddings, same grids and aspect ratios), and only the text is replaced
 * by bars, so the photographs and the market cells land where the page puts
 * them. `pb-mobile-nav` matches the page, so the skeleton reserves exactly the
 * space the page will.
 */

function Bar({ className = '' }: { className?: string }) {
  return <div className={`skeleton rounded ${className}`} />
}

function Lines({ n }: { n: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: n }).map((_, i) => (
        <Bar key={i} className={`h-4 ${i === n - 1 ? 'w-1/2' : 'w-full'}`} />
      ))}
    </div>
  )
}

export default function Loading() {
  return (
    <div className="surface-dark min-h-screen pb-mobile-nav">
      {/* Navbar — h-14 / sm:h-16 WITH the bottom rule, because /vision renders
          <Navbar> without `flush`. */}
      <div className="sticky top-0 z-50 border-b border-line bg-canvas/80 backdrop-blur-xl">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex h-14 items-center justify-between sm:h-16">
            <div className="flex items-center gap-8">
              <Bar className="h-7 w-24" />
              <div className="hidden gap-6 md:flex">
                <Bar className="h-4 w-16" />
                <Bar className="h-4 w-16" />
                <Bar className="h-4 w-24" />
              </div>
            </div>
            <Bar className="h-9 w-20" />
          </div>
        </div>
      </div>

      {/* ── HERO: eyebrow, two-line title, lead, CTAs, four photographs ── */}
      <section className="mx-auto max-w-6xl px-4 pb-16 pt-14 sm:px-6 sm:pb-24 sm:pt-20 lg:px-8">
        <Bar className="h-4 w-20" />
        <div className="mt-3 h-px w-10 bg-surface-raised" />
        <div className="mt-6 max-w-4xl space-y-2 lg:space-y-3">
          <Bar className="h-[34px] w-[60%] sm:h-[44px] lg:h-[68px]" />
          <Bar className="h-[34px] w-[85%] sm:h-[44px] lg:h-[68px]" />
        </div>
        <div className="mt-6 max-w-[52ch]">
          <Lines n={3} />
        </div>
        <div className="mt-8 flex flex-wrap items-center gap-2.5">
          <Bar className="h-10 w-[128px]" />
          <Bar className="h-10 w-[140px]" />
        </div>
        <div className="mt-12 grid grid-cols-2 gap-2 sm:mt-16 sm:gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Bar key={i} className={`aspect-[4/5] ${i >= 2 ? 'hidden sm:block' : ''}`} />
          ))}
        </div>
      </section>

      {/* ── STORY ── */}
      <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
        <div className="grid gap-6 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-12">
          <Bar className="h-[30px] w-[70%] lg:h-[40px]" />
          <div className="max-w-[60ch] space-y-4">
            <Lines n={3} />
            <Lines n={3} />
          </div>
        </div>
      </section>

      {/* ── MARKETS: four filled cells ── */}
      <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
        <Bar className="h-[30px] w-[180px] lg:h-[40px]" />
        <div className="mt-3 max-w-[58ch]">
          <Lines n={2} />
        </div>
        <div className="mt-8 grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <Bar key={i} className="min-h-[124px] sm:min-h-[148px]" />
          ))}
        </div>
      </section>

      {/* ── PRINCIPLES: four, two columns from md ── */}
      <section className="mx-auto max-w-6xl px-4 pb-16 sm:px-6 sm:pb-24 lg:px-8">
        <Bar className="h-4 w-28" />
        <div className="mt-8 grid gap-x-12 gap-y-10 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="flex gap-4 sm:gap-6">
              <Bar className="mt-1 h-4 w-4 shrink-0" />
              <div className="min-w-0 flex-1">
                <Bar className="h-6 w-[70%]" />
                <Bar className="mt-2 h-4 w-[45%]" />
                <div className="mt-3 max-w-[48ch]">
                  <Lines n={3} />
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ── CLOSING: the photograph ── */}
      <section className="mx-auto max-w-6xl px-4 pb-20 sm:px-6 sm:pb-28 lg:px-8">
        <Bar className="aspect-[4/5] sm:aspect-[16/8]" />
      </section>
    </div>
  )
}
