import { expect, test } from '@playwright/test'

import { allowsFraming } from '../src/lib/framing-headers'

// Live previews load only on large screens with a mouse
test.skip(({ isMobile }) => isMobile, 'Phones and tablets always show screenshots')

test('a frame the site refuses still fires load, so load proves nothing', async ({ page }) => {
	await page.setContent(
		'<iframe src="https://erp.jodidrilling.com" width="800" height="500" onload="window.loaded = true"></iframe>',
	)
	await page.waitForFunction(() => (window as Window & { loaded?: boolean }).loaded === true)
	// The browser drew its own error page in the frame, and the parent page was never told
	const frame = page.frames().find((candidate) => candidate !== page.mainFrame())
	expect(frame?.url()).not.toContain('jodidrilling.com')
})

test('a site that refuses framing shows its screenshot, not a blank frame', async ({ page }) => {
	await page.goto('/?live=baseline')
	const nav = page.getByRole('navigation', { name: 'Jump to a project' })
	await nav.getByRole('button', { name: 'Jodi Drilling ERP' }).focus()
	await page.keyboard.press('Enter')
	const jodi = page.locator('#work-jodi')
	await expect(jodi.getByRole('heading', { level: 3 })).toBeInViewport()
	// Give the idle loader time to mount a frame, if it is going to
	await page.waitForTimeout(4000)
	await expect(jodi.getByRole('button', { name: 'Interact' })).toHaveCount(0)
	await expect(jodi.locator('iframe')).toHaveCount(0)
	await expect(jodi.getByRole('img', { name: 'Jodi Drilling ERP sign-in page' })).toBeVisible()
})

test('the framing check reads X-Frame-Options and frame-ancestors', () => {
	const check = (headers: Record<string, string>) => allowsFraming(new Headers(headers))
	expect(check({})).toBe(true)
	expect(check({ 'x-frame-options': 'SAMEORIGIN' })).toBe(false)
	expect(check({ 'x-frame-options': 'DENY' })).toBe(false)
	expect(check({ 'content-security-policy': "frame-ancestors 'none'" })).toBe(false)
	expect(check({ 'content-security-policy': "frame-ancestors 'self'" })).toBe(false)
	expect(check({ 'content-security-policy': 'frame-ancestors *' })).toBe(true)
	// frame-ancestors overrides X-Frame-Options when both are sent
	expect(
		check({
			'x-frame-options': 'DENY',
			'content-security-policy': 'frame-ancestors https://nathanielquansah.com',
		}),
	).toBe(true)
})
