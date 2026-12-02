/**
 * Injects party-specific link-preview tags into the SPA's index.html.
 *
 * The tags we manage (title, description, og:*, twitter:*) are removed from the document and the
 * freshly rendered, escaped block is appended to <head>. In the Workers runtime this streams through
 * HTMLRewriter; elsewhere (node tests, or if HTMLRewriter is unavailable) it falls back to string
 * replacement with the same result.
 */

/** Matches the `<meta>` tags we replace: description, og:* and twitter:*. */
const managedMetaPattern = /<meta\s+(?:name|property)=["'](?:description|og:[\w:]+|twitter:[\w:]+)["'][^>]*>\s*/gi;
const titlePattern = /<title>[\s\S]*?<\/title>\s*/gi;

/** String-based injection (pure, used in tests and as the fallback). */
export function injectHeadTagsString(html: string, tags: string): string {
	const stripped = html.replace(titlePattern, "").replace(managedMetaPattern, "");
	const headClose = stripped.search(/<\/head>/i);
	if (headClose === -1) return stripped;
	return `${stripped.slice(0, headClose)}\t${tags}\n\t</head>${stripped.slice(headClose + "</head>".length)}`;
}

/** Response headers for a rewritten page: HTML, short-lived cache, no stale validators. */
function rewrittenHeaders(source: Headers): Headers {
	const headers = new Headers();
	headers.set("Content-Type", source.get("Content-Type") ?? "text/html; charset=utf-8");
	// Revalidate every time: party details change, and stale HTML could point at deleted bundles after a deploy.
	headers.set("Cache-Control", "no-cache");
	headers.set("X-Content-Type-Options", "nosniff");
	return headers;
}

/** Rewrites an index.html response so its head carries `tags`. */
export async function injectHeadTags(response: Response, tags: string): Promise<Response> {
	const headers = rewrittenHeaders(response.headers);
	if (typeof HTMLRewriter === "undefined") {
		const html = await response.text();
		return new Response(injectHeadTagsString(html, tags), { status: 200, headers });
	}
	const remove = { element: (element: Element) => { element.remove(); } };
	const rewritten = new HTMLRewriter()
		.on("title", remove)
		.on('meta[name="description"]', remove)
		.on('meta[property^="og:"]', remove)
		.on('meta[name^="twitter:"]', remove)
		.on("head", { element: (element) => { element.append(`\t${tags}\n\t`, { html: true }); } })
		.transform(new Response(response.body, { status: 200, headers }));
	return rewritten;
}
