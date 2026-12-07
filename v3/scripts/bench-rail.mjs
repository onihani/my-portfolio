// Desktop benchmark for the work rail's live previews.
//
// Same conditions every run: 1440x900, 4x CPU throttling on the page and on every
// cross-origin iframe process, the same scripted scroll through the rail and back,
// then three clicks on the logo row. Each design runs several times; the median counts.
//
//   npm run build && npm run start -- -p 3200      (in another terminal)
//   npm run bench                                   (all designs, 5 runs each)
//   npm run bench -- --designs=windowed --runs=1 --headed
//   npm run bench -- --url=https://your-preview.vercel.app --designs=windowed

import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { chromium } from '@playwright/test'

const args = Object.fromEntries(
	process.argv.slice(2).map((arg) => {
		const [key, value] = arg.replace(/^--/, '').split('=')
		return [key, value ?? 'true']
	}),
)

const BASE_URL = args.url ?? 'http://localhost:3200'
// 'off' is the control: screenshots only, the floor every design is compared with
const DESIGNS = (args.designs ?? 'off,baseline,windowed,facade,paused').split(',')
const RUNS = Number(args.runs ?? 5)
const OUT = args.out ?? 'bench/latest.csv'
const HEADED = args.headed === 'true'

/* Budgets, fixed before any design was changed */
const BUDGET = {
	// At most 5 points more dropped frames than the screenshots-only control. A flat 5% was the first
	// budget, but the control itself drops about 8% in this harness, so no design could ever pass it.
	droppedPts: 5,
	longTasks: 0, // no main-thread task over 50ms during the scroll
	inpMs: 200, // the slowest click on the logo row
	totalMemMB: 1200, // set from the baseline: about 70% of its median (1,750MB)
}

const VIEWPORT = { width: 1440, height: 900 }
const CPU_THROTTLE = 4
const STEP_PX = 100
const STEP_MS = 50

// Counts frames, long tasks, input delay and mounted iframes inside the page
const instrument = () => {
	const state = { recording: false, frames: [], longTasks: [], events: [], peakFrames: 0 }
	window.__bench = state
	const tick = (time) => {
		if (state.recording) state.frames.push(time)
		const mounted = document.querySelectorAll('iframe.live-frame').length
		if (mounted > state.peakFrames) state.peakFrames = mounted
		requestAnimationFrame(tick)
	}
	requestAnimationFrame(tick)
	new PerformanceObserver((list) => {
		if (!state.recording) return
		for (const entry of list.getEntries()) state.longTasks.push(entry.duration)
	}).observe({ type: 'longtask', buffered: false })
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) {
			if (entry.interactionId) state.events.push(entry.duration)
		}
	}).observe({ type: 'event', durationThreshold: 16, buffered: false })
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b)
	const middle = Math.floor(sorted.length / 2)
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

// Memory footprint of every Chrome process (browser, GPU, the page and each iframe's own renderer).
// This is the figure Activity Monitor and Chrome's Task Manager show; the page's JS heap misses the iframes.
const toMB = (text) => {
	const value = parseFloat(text)
	if (text.endsWith('G')) return value * 1024
	if (text.endsWith('K')) return value / 1024
	if (text.endsWith('B')) return value / 1024 / 1024
	return value
}
const chromeMemory = async (browser) => {
	const cdp = await browser.newBrowserCDPSession()
	const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
	await cdp.detach()
	const ids = new Set(processInfo.map((process) => String(process.id)))
	const footprint = execFileSync('top', ['-l', '1', '-stats', 'pid,mem'], { encoding: 'utf8' })
		.split('\n')
		.map((line) => line.trim().split(/\s+/))
		.filter(([pid, mem]) => ids.has(pid) && mem)
		.reduce((sum, [, mem]) => sum + toMB(mem.replace(/[+-]$/, '')), 0)
	return {
		totalMemMB: footprint,
		renderers: processInfo.filter((process) => process.type === 'renderer').length,
	}
}

const runOnce = async (design, run) => {
	const browser = await chromium
		.launch({ headless: !HEADED, channel: 'chrome' })
		.catch(() => chromium.launch({ headless: !HEADED }))
	const context = await browser.newContext({ viewport: VIEWPORT })
	const page = await context.newPage()
	await page.addInitScript(instrument)

	// Throttle the page and every cross-origin iframe, so the whole machine is slow, not just the page
	const throttled = new WeakSet()
	const throttle = async (target) => {
		if (throttled.has(target)) return
		try {
			const cdp = await context.newCDPSession(target)
			await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_THROTTLE })
			throttled.add(target)
		} catch {
			// Same-process frames share the page's throttling already
		}
	}
	await throttle(page)
	page.on('framenavigated', (frame) => {
		if (frame !== page.mainFrame()) void throttle(frame)
	})

	// Bytes over the network, the page's own and the embedded sites'
	const sizes = []
	page.on('requestfinished', (request) => {
		sizes.push(
			request
				.sizes()
				.then((size) => size.responseBodySize + size.responseHeadersSize)
				.catch(() => 0),
		)
	})

	await page.goto(`${BASE_URL}/?live=${design}`, { waitUntil: 'load' })
	await page.waitForTimeout(3000)

	const rail = await page.evaluate(() => {
		const section = document.querySelector('section.work')
		const top = section.getBoundingClientRect().top + window.scrollY
		return { top, travel: section.offsetHeight - window.innerHeight }
	})
	await page.evaluate((top) => window.scrollTo(0, top), rail.top)
	await page.waitForTimeout(2000)
	await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2)

	// The scripted scroll: right through the rail, then back to the first card
	await page.evaluate(() => {
		window.__bench.recording = true
		window.__bench.startedAt = performance.now()
	})
	const steps = Math.ceil(rail.travel / STEP_PX)
	for (const direction of [1, -1]) {
		for (let step = 0; step < steps; step += 1) {
			await page.mouse.wheel(0, direction * STEP_PX)
			await page.waitForTimeout(STEP_MS)
		}
	}
	const scroll = await page.evaluate(() => {
		const state = window.__bench
		state.recording = false
		const elapsed = performance.now() - state.startedAt
		const expected = Math.round(elapsed / (1000 / 60))
		return {
			droppedPct: Math.max(0, ((expected - state.frames.length) / expected) * 100),
			longTasks: state.longTasks.length,
			maxLongTaskMs: state.longTasks.length ? Math.max(...state.longTasks) : 0,
		}
	})

	// Interaction latency on the rail's own controls (keyboard, so a moving card can't block the press)
	await page.waitForTimeout(1500)
	const nav = page.getByRole('navigation', { name: 'Jump to a project' })
	for (const name of ['GASU', 'Kendal AI', 'WayaSend']) {
		await nav.getByRole('button', { name }).focus()
		await page.keyboard.press('Enter')
		await page.waitForTimeout(2000)
	}

	const cdp = await context.newCDPSession(page)
	await cdp.send('Performance.enable')
	const { metrics } = await cdp.send('Performance.getMetrics')
	const pageHeap = metrics.find((metric) => metric.name === 'JSHeapUsedSize')?.value ?? 0
	const { events, peakFrames } = await page.evaluate(() => window.__bench)
	const memory = await chromeMemory(browser)
	const bytes = (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0)
	await browser.close()

	const result = {
		design,
		run,
		...scroll,
		inpMs: events.length ? Math.max(...events) : 0,
		netKB: bytes / 1024,
		pageHeapMB: pageHeap / 1024 / 1024,
		...memory,
		peakIframes: peakFrames,
	}
	console.log(
		`  ${design} #${run}: dropped ${result.droppedPct.toFixed(1)}%  long tasks ${result.longTasks}  INP ${Math.round(result.inpMs)}ms  memory ${Math.round(result.totalMemMB)}MB  renderers ${result.renderers}  network ${Math.round(result.netKB)}KB  iframes ${peakFrames}`,
	)
	return result
}

const COLUMNS = [
	'design',
	'run',
	'droppedPct',
	'longTasks',
	'maxLongTaskMs',
	'inpMs',
	'netKB',
	'pageHeapMB',
	'totalMemMB',
	'renderers',
	'peakIframes',
]

const rows = []
const summary = []
console.log(
	`Rail benchmark: ${BASE_URL}, ${VIEWPORT.width}x${VIEWPORT.height}, ${CPU_THROTTLE}x CPU, ${RUNS} runs per design`,
)
for (const design of DESIGNS) {
	const results = []
	for (let run = 1; run <= RUNS; run += 1) results.push(await runOnce(design, run))
	rows.push(...results)
	const mid = { design, run: 'median' }
	for (const column of COLUMNS.slice(2)) mid[column] = median(results.map((r) => r[column]))
	mid.spreadMemMB =
		Math.max(...results.map((r) => r.totalMemMB)) - Math.min(...results.map((r) => r.totalMemMB))
	rows.push(mid)
	summary.push(mid)
}

const format = (value) => (typeof value === 'number' ? value.toFixed(1) : value)
mkdirSync(dirname(OUT), { recursive: true })
writeFileSync(
	OUT,
	[COLUMNS.join(','), ...rows.map((row) => COLUMNS.map((c) => format(row[c])).join(','))].join(
		'\n',
	) + '\n',
)

const pass = (ok) => (ok ? 'pass' : 'FAIL')
const floor = summary.find((mid) => mid.design === 'off')?.droppedPct ?? 0
console.log('\nMedians against the budgets')
console.table(
	summary.map((mid) => ({
		design: mid.design,
		'dropped %': `${mid.droppedPct.toFixed(1)} ${pass(mid.droppedPct <= floor + BUDGET.droppedPts)}`,
		'long tasks': `${mid.longTasks} ${pass(mid.longTasks <= BUDGET.longTasks)}`,
		'INP ms': `${Math.round(mid.inpMs)} ${pass(mid.inpMs < BUDGET.inpMs)}`,
		'memory MB': `${Math.round(mid.totalMemMB)} ${pass(mid.totalMemMB <= BUDGET.totalMemMB)}`,
		'network KB': Math.round(mid.netKB),
		'peak iframes': mid.peakIframes,
	})),
)
console.log(`Every run written to ${OUT}`)
