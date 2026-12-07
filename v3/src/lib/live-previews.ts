import { cacheLife } from 'next/cache'

import type { Project } from '@/content/types'
import { allowsFraming } from '@/lib/framing-headers'

/**
 * Asks a site once an hour whether it can be framed. It runs while the page is prerendered and
 * then in the background, never while a visitor waits. If the site is down, slow or says no,
 * the card keeps its screenshot.
 */
const canFrame = async (url: string): Promise<boolean> => {
	'use cache'
	cacheLife('hours')
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(8000) })
		await response.body?.cancel()
		return response.ok && allowsFraming(response.headers)
	} catch {
		return false
	}
}

/**
 * The live preview on each card, if it should have one.
 * Rollback: set LIVE_PREVIEWS=off in Vercel and redeploy, and every card shows screenshots.
 * Headers can't catch a site that allows framing but draws an empty page in a frame
 * (Soccersm does), so those keep liveUrl: null by hand in projects.ts.
 */
export const withLivePreviews = async (projects: Array<Project>): Promise<Array<Project>> => {
	const isOn = process.env.LIVE_PREVIEWS !== 'off'
	return Promise.all(
		projects.map(async (project) => ({
			...project,
			shots: await Promise.all(
				project.shots.map(async (shot) => ({
					...shot,
					liveUrl: isOn && shot.liveUrl && (await canFrame(shot.liveUrl)) ? shot.liveUrl : null,
				})),
			),
		})),
	)
}
