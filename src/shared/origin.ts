/** Origins for absolute links the app hands out (calendar feeds, party URLs, sign-in emails). */

export const PRODUCTION_ORIGIN = "https://christmasdo.app";

export function isLocalHostname(hostname: string): boolean {
	return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/**
 * Origin for links we hand out: https://christmasdo.app in production; localhost keeps its own origin
 * (local development). Any other host is forced to https or, with `pinned` (links that carry a
 * secret, such as sign-in emails, whose target must never follow a spoofed Host header), replaced by
 * the production origin.
 */
export function publicOrigin(href: string, { pinned = false }: { pinned?: boolean } = {}): string {
	const url = new URL(href);
	if (url.hostname === "christmasdo.app" || url.hostname.endsWith(".christmasdo.app")) return PRODUCTION_ORIGIN;
	if (isLocalHostname(url.hostname)) return `${url.protocol}//${url.host}`;
	return pinned ? PRODUCTION_ORIGIN : `https://${url.host}`;
}
