# Work rail benchmark

`npm run bench` measures the desktop work rail with its live previews. Start a production server first
(`npm run build && npm run start -- -p 3200`).

## Why

The only Lighthouse report (`lighthouse/home.report.json`, 19 Nov 2026) scored 98, but it ran on a
412px mobile viewport. Live previews load only at 1024px and up with a mouse, so the most expensive
part of the page had never been measured.

## Conditions

- 1440x900 viewport, Chrome, 4x CPU throttling on the page and on every cross-origin iframe process
- The same scripted scroll every run: 100px wheel steps every 50ms through the rail and back, then
  three presses on the logo row
- Five runs per design, median reported; every run is in `results.csv`
- `off` is a control with no live previews at all (screenshots only)

## Budgets (fixed before any design changed)

| Budget                     | Limit                                             |
| -------------------------- | ------------------------------------------------- |
| Dropped frames             | at most 5 points above the `off` control          |
| Long tasks while scrolling | none over 50ms                                    |
| INP on the logo row        | under 200ms                                       |
| Memory (all processes)     | at most 1,200MB, about 70% of the baseline median |
| Mobile Lighthouse          | no regression (mobile never loads live previews)  |

The first dropped-frame budget was a flat 5%. The control with no iframes drops about 7% in this
harness, so no design could ever pass it; the budget became relative to the control.

## Results (medians of five runs)

| Design   | Dropped frames | Long tasks | INP  | Memory  | Network | Peak iframes | Verdict              |
| -------- | -------------- | ---------- | ---- | ------- | ------- | ------------ | -------------------- |
| off      | 6.9%           | 0          | 16ms | 606MB   | 0.4MB   | 0            | control              |
| baseline | 15.5%          | 0          | 24ms | 1,724MB | 17.1MB  | 6            | fails frames, memory |
| windowed | 7.5%           | 0          | 16ms | 1,147MB | 2.6MB   | 2            | **passes, shipped**  |
| facade   | 6.9%           | 0          | 16ms | 831MB   | 1.2MB   | 3            | passes, loses live   |
| paused   | 11.2%          | 0          | 40ms | 1,321MB | 12.5MB  | 6            | fails memory         |

Spread between runs (min to max): dropped frames baseline 12.0 to 17.3%, windowed 6.7 to 8.5%;
memory baseline 1,424 to 1,929MB, windowed 987 to 1,383MB. INP moved between 16 and 40ms in every
design, more than the gaps between designs, so it is not used to choose (all designs pass it).
Memory is the noisiest number: a single extra run (`heap-check.csv`) put windowed above baseline,
which is why one run is never enough.

`heap-check.csv` also shows the page's own JS heap sitting at 4 to 5MB in every design while the
whole footprint is 600 to 1,500MB: each embedded site runs in its own process, so the page heap
cannot see them. Chrome's Task Manager (Shift+Esc) shows the same, one subframe process per site.

## Decision

**Windowed** ships. It meets every budget and the card in view stays a real, live site, which is the
point of the feature. The facade wins on every number, but most visitors would never see a live site
unless they rest the pointer on one, which throws away what the owner asked for. Paused proves that
hiding off-screen frames trims frame drops a little but does nothing for memory: the hidden sites
keep their processes and keep running scripts.

Trade-off accepted: scrolling back to a card reloads its site. The screenshot sits under every frame
and the frame fades in only once loaded, so it reads as screenshot, then live, never a blank flash.

## Blocked frames

`src/lib/live-previews.ts` checks each site's `X-Frame-Options` and CSP `frame-ancestors` on the
server, inside `'use cache'` with `cacheLife('hours')`. The build output shows `/` still prerendered
(static) with a 1h revalidate, so the check never runs while a visitor waits. A site that refuses
framing, is down or is slow keeps its screenshot. Jodi's ERP (`X-Frame-Options: SAMEORIGIN`) now
falls back automatically.

Not caught: Soccersm allows framing in its headers but draws an empty page in a frame. That can't be
seen from headers or from outside a cross-origin frame, so it stays a screenshot by hand in
`projects.ts`.

## Rollback

- All live previews off: set `LIVE_PREVIEWS=off` in Vercel's environment variables and redeploy.
- One site off: set that shot's `liveUrl` to `null` in `src/content/projects.ts`.
- Strategy: change `liveStrategy` in `src/content/site.ts`.
