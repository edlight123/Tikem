# Draws and bonus entries

Status: v1, asked for by the owner on 2026-12-03 ("analyze everything, do the
spec and implement"). Inspired by Global Citizen Rewards and the Met Opera
rush lottery. First intended use: a 50-seat EdLight networking night.

## Goal

A free event with more demand than seats can fill them by **random draw**
instead of first come, first served:

1. Guests **enter the draw** for free (signed-in account, one entry each).
2. Every guest gets a **personal link**. Each friend who enters through it is
   a **bonus entry** (up to 5), so the draw spreads by word of mouth.
3. The host presses **Draw**. Winners are picked at random, weighted by
   entries.
4. Winners have **2 to 6 hours** (host's choice, 3 by default) to **confirm**.
   Confirming issues their free ticket. An unconfirmed spot expires and the
   host can draw again.
5. When the host is done, **Close the draw** tells everyone left that they
   were not picked this time.

## What we took from Global Citizen, and what we left

| Global Citizen | Tikèm v1 |
| --- | --- |
| Random computer draw | Weighted random draw, logged in `draw_runs` |
| One account per person | One entry per account (deterministic id) |
| Points for actions, spent on entries | **Left out.** Replaced by the one action that helps Tikèm: bring a friend = +1 entry |
| Silver/Gold/Platinum entry tiers | Left out |
| Instant-win draws | Left out (closest to a game of chance) |
| Winners told about a week ahead | 2 to 6 hour confirmation window, then re-draw (the Met model) |
| Public winners page | Left out in v1 (privacy); the host sees everything |

Entry is always free. Winners of a free event pay nothing. (A paid
"winners buy at a discount" draw is v2: it needs a payment link per winner
and a seat hold during the window. See approval lists' paid TODO.)

## Built on approval lists

A draw event **is** an approval-list event (`requires_approval: true`,
docs/specs/approval-lists-and-plus-ones.md) with one more setting. So
everything approval lists already guarantee holds: free events only, direct
claims refused (`approval_required`), the paid rails refuse free lines,
password gate, plus-ones and families, the one-claim lock, inventory shards,
and the free-claim issuance (`issueFreeClaim`).

An entry is an `attend_requests/{eventId}__{uid}` doc. The host can still
approve a row by hand (a VIP, a speaker) exactly as on a normal list.

## Settings (on `events/{id}`)

| field | type | meaning |
| --- | --- | --- |
| `selection_mode` | `'host'` \| `'draw'`, absent = `'host'` | how guests on the list are chosen |
| `draw_closes_at` | ISO string or null | entries refused after this instant; null = open until the host closes the draw |
| `draw_confirm_hours` | integer 2..6, default 3 | the winners' window |
| `draw_show_count` | boolean, default true | the event page shows "N people entered" |

Helpers (pure, `lib/draws/rules.ts`, mirrored in `mobile/lib/draws.ts`):
`isDrawEvent(event)`, `drawConfirmHours(event)`, `drawEntriesOpen(event, now)`,
`entryWeight(doc)`, `BONUS_ENTRIES_MAX = 5`.

## Entry fields (added to `attend_requests`)

| field | meaning |
| --- | --- |
| `ref_code` | 8-char code for the entrant's personal link (`/events/{id}?draw={code}`) |
| `referred_by` | the request id whose link brought this entrant (set once, at the FIRST entry only) |
| `bonus_entries` | 0..5, +1 per friend who entered through the link |
| `selected_at`, `confirm_by`, `draw_run_id` | set when picked |
| `status` | adds `selected`, `confirming` (transient), `expired`, `not_selected` to the approval statuses |

Status flow on a draw event:

```
pending ──draw──▶ selected ──confirm──▶ confirming ──▶ approved (tickets issued)
   │                 │  └──window passes──▶ expired
   │                 └──guest declines──▶ cancelled
   └──close draw──▶ not_selected
```

`confirm` refusals (sold out, etc.) put the entry back to `selected` with
`last_error` while the window is still open. A `selected` entry whose
`confirm_by` has passed is shown and treated as `expired` everywhere, even
before the sweep writes it.

## The draw

`POST /api/organizer/events/[id]/requests` `{ action: 'draw', count? }`:

- Seat budget = seats left now (`seatsLeftNow`) minus seats held by
  `selected` entries still inside their window. Unlimited capacity: the host
  must give `count` (people).
- Pool = `pending` entries. Weight = 1 + `bonus_entries`.
- Weighted sampling without replacement (Efraimidis–Spirakis: key =
  u^(1/w), highest keys win), with `crypto` randomness. An entrant whose party
  (1 + plus-ones) no longer fits the remaining budget is skipped, the next key
  is tried.
- Winners move `pending → selected` in a transaction each (a row the host
  approved by hand meanwhile is skipped), with `confirm_by = now + hours`.
- A `draw_runs/{auto}` doc records event, actor, time, pool size, total
  weight, budget, winner ids and the algorithm name.
- Winners are told by **push + in-app + email** ("You were picked. Confirm by
  3:40 PM"), time printed on the event's clock (12-hour for Haiti).
  WhatsApp is v2 (it needs an approved Meta template).

`{ action: 'close_draw' }`: every `pending` entry becomes `not_selected` and
gets a push + in-app note (no email). Entries are refused from then on
(`draw_closed` on the event, written by the server).

## Bonus entries

- The event page reads `?draw=CODE` and sends it as `drawRef` with the entry.
- Credited only when the entry is **new** (not a re-opened cancel), the code
  belongs to another entrant **of the same event**, and the referrer's entry
  is still `pending`. Credit is +1, capped at `BONUS_ENTRIES_MAX`, inside a
  transaction. The referrer gets an in-app + push "A friend entered with your
  link. You now have N entries."
- Abuse: one entry per account, the cap of 5, and the host's view shows each
  row's referrals. Requiring a verified phone to enter is v2.

## Expiry

The inventory sweep cron (every 2 minutes) calls `expireDrawSelections()`:
`selected` entries past `confirm_by` become `expired`, with a push "Your spot
was released". The host sees the freed seats and can draw again.

## Organizer notifications

On a draw event the host is NOT pushed for every entry (2,000 entries would be
2,000 pushes). They see counts on the Requests page.

## Screens

- **Composers** (web and app): under "Require approval", a choice
  "How guests are chosen: You choose / Random draw". Draw shows: entries
  close (optional date-time), time to confirm (2 / 3 / 4 / 6 h), show the
  number of entrants.
- **Event page** (web and app): "Enter the draw" instead of "Request to join";
  states In the draw (with entries count and the share link), Picked (confirm
  button + countdown), Confirmed, Expired, Not picked, Entries closed.
- **Requests page** (web and app): a draw panel (entrants, total entries, seats
  available, picked and waiting, confirmed), a Draw button with a count, a
  Close the draw button; rows show entries and referrals; tabs In the draw /
  Picked / Confirmed / Not picked.

## Rules and indexes

`attend_requests`, `draw_runs`, `draw_stats` are server-only (default deny).
`draw_closed` is added to the event's server-only fields. No composite
indexes: queries are equality on `event_id` (+ `ref_code`, or `status` for
the sweep).
