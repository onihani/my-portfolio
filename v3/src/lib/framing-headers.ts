/** Hosts this site is served from; a site that names one of them in frame-ancestors lets us frame it */
const OUR_HOSTS = ['nathanielquansah.com', 'localhost', 'vercel.app']

/**
 * Reads a site's response headers to tell whether another site may show it in a frame.
 * CSP frame-ancestors wins over X-Frame-Options when both are sent, as it does in browsers.
 */
export const allowsFraming = (headers: Headers): boolean => {
	const csp = headers.get('content-security-policy') ?? ''
	const ancestors = /frame-ancestors([^;]*)/i.exec(csp)?.[1]?.trim()
	if (ancestors !== undefined) {
		return ancestors
			.split(/\s+/)
			.some(
				(source) =>
					source === '*' || source === 'https:' || OUR_HOSTS.some((host) => source.includes(host)),
			)
	}
	const frameOptions = headers.get('x-frame-options')?.toLowerCase() ?? ''
	return !frameOptions.includes('deny') && !frameOptions.includes('sameorigin')
}
