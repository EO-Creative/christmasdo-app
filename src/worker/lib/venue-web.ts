/**
 * Careful fetching of third-party pages for venue details (lib/venue-details.ts): a venue's own homepage
 * (meta description, respecting robots.txt) and a Wikipedia page summary.
 *
 * Safety: only http(s) URLs on public-looking host names (no IP literals, localhost or internal names,
 * no credentials, default ports only); redirects are followed by hand (≤ 3), re-validating each hop and
 * its robots.txt; bodies are read up to a byte cap; nothing fetched is ever rendered as HTML (callers get
 * plain, cleaned text). Every request identifies as {@link BOT_USER_AGENT}, with no personal contact data.
 */
import { isRecord } from "./validation.ts";

export const BOT_USER_AGENT = "ChristmasDoBot/1.0 (+https://christmasdo.app)";
/** The product token robots.txt groups are matched against (case-insensitive). */
export const BOT_TOKEN = "christmasdobot";
export const WEBSITE_TIMEOUT_MS = 5_000;
export const MAX_PAGE_BYTES = 256 * 1024;
export const MAX_ROBOTS_BYTES = 64 * 1024;
export const MAX_REDIRECTS = 3;
export const DESCRIPTION_MAX_CHARS = 300;
const MAX_URL_LENGTH = 500;

/* ----- URLs ----- */

const blockedHostSuffixes = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home", ".corp", ".arpa", ".test", ".invalid", ".example"];
/** Our own site (and its subdomains) is never fetched as a "venue website". */
export const OWN_HOSTS: readonly string[] = ["christmasdo.app"];

const isHostOrSubdomain = (host: string, parent: string) => host === parent || host.endsWith(`.${parent}`);

/**
 * The URL when it is safe to fetch: http(s), a public-looking DNS name (letters TLD), no IP literal,
 * no credentials, default port, not our own site ({@link OWN_HOSTS} plus `ownHosts`, e.g. the request's
 * host). A bare "www.example.co.uk" is read as https. Undefined otherwise.
 */
export function safePublicUrl(raw: unknown, base?: URL, ownHosts: readonly string[] = []): URL | undefined {
	if (typeof raw !== "string") return undefined;
	const text = raw.trim();
	if (!text || text.length > MAX_URL_LENGTH || /[\s\p{Cc}]/u.test(text)) return undefined;
	let url: URL;
	try {
		url = base ? new URL(text, base) : new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
	} catch {
		return undefined;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	if (url.username || url.password || url.port !== "") return undefined;
	const host = url.hostname.toLowerCase().replace(/\.$/, "");
	if (!host || host.startsWith("[") || host.includes(":")) return undefined; // IPv6 literal
	if (/^[\d.]+$/.test(host) || /^0x/i.test(host)) return undefined; // IPv4 literal (any spelling)
	if (host === "localhost" || blockedHostSuffixes.some((suffix) => host.endsWith(suffix))) return undefined;
	if ([...OWN_HOSTS, ...ownHosts].some((own) => own && isHostOrSubdomain(host, own.toLowerCase().replace(/\.$/, "")))) return undefined;
	const labels = host.split(".");
	if (labels.length < 2 || labels.some((label) => !label || label.length > 63)) return undefined;
	const tld = labels[labels.length - 1];
	if (!/^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return undefined;
	url.hash = "";
	return url;
}

/* ----- Reading bodies ----- */

/** Reads at most `maxBytes` of the body (cancelling the rest). */
export async function readCapped(response: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
	if (!response.body) return { bytes: new Uint8Array(), truncated: false };
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	let truncated = false;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			const room = maxBytes - total;
			if (value.byteLength >= room) {
				chunks.push(value.subarray(0, room));
				total += room;
				truncated = value.byteLength > room;
				if (!truncated) {
					// Exactly full: anything more is over the cap.
					const next = await reader.read();
					truncated = !next.done;
				}
				break;
			}
			chunks.push(value);
			total += value.byteLength;
		}
	} finally {
		reader.cancel().catch(() => undefined);
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { bytes, truncated };
}

function decode(bytes: Uint8Array, contentType: string | null): string {
	const charset = /charset=["']?([\w-]+)/i.exec(contentType ?? "")?.[1]?.toLowerCase();
	try {
		return new TextDecoder(charset && charset !== "utf8" ? charset : "utf-8").decode(bytes);
	} catch {
		return new TextDecoder("utf-8").decode(bytes);
	}
}

/* ----- Text cleaning ----- */

const namedEntities: Record<string, string> = {
	amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
	rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", pound: "£", euro: "€", copy: "©", reg: "®", trade: "™",
};

export function decodeEntities(text: string): string {
	return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, entity: string) => {
		if (entity[0] === "#") {
			const code = entity[1] === "x" || entity[1] === "X" ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : " ";
		}
		return namedEntities[entity.toLowerCase()] ?? match;
	});
}

/** Plain text: entities decoded, tags and control characters removed, whitespace collapsed. */
export function plainText(text: string): string {
	return decodeEntities(text.slice(0, 20_000)).replace(/<[^>]{0,500}>/g, " ").replace(/[\p{Cc}\p{Cf}<>]/gu, " ")
		.replace(/\s+/g, " ").trim();
}

/** Caps text at `max` characters, ending at a sentence or word boundary with "…" when cut. */
export function capText(text: string, max = DESCRIPTION_MAX_CHARS): string {
	if (text.length <= max) return text;
	const slice = text.slice(0, max);
	const sentence = slice.search(/[.!?](?=[^.!?]*$)/);
	if (sentence >= max * 0.6) return slice.slice(0, sentence + 1);
	const space = slice.lastIndexOf(" ");
	return `${(space > max * 0.6 ? slice.slice(0, space) : slice.slice(0, max - 1)).replace(/[\s,;:–—-]+$/, "")}…`;
}

const boilerplate = [
	/^(?:home(?:\s*page)?|index|untitled|default|welcome|coming soon|under construction|maintenance mode)\b[\s.!|-]*$/i,
	/just another wordpress site/i,
	/^(?:page not found|404\b|not found|error\b|access denied|forbidden)/i,
	/(?:this domain|domain (?:is )?for sale|buy this domain|parked (?:free|domain)|domain name registration)/i,
	/(?:we use cookies|cookie policy|enable javascript|javascript is (?:disabled|required)|your browser)/i,
	/^(?:site|website|description|meta description)\b/i,
	/lorem ipsum/i,
];

/**
 * A usable description from site text, or undefined: cleaned, a leading "Welcome to our website."
 * sentence removed, boilerplate and near-empty text dropped, capped at {@link DESCRIPTION_MAX_CHARS}.
 */
export function cleanDescription(raw: string | null | undefined, venueName?: string): string | undefined {
	if (!raw) return undefined;
	let text = plainText(raw);
	text = text.replace(/^welcome to (?:our|the) (?:new )?(?:website|web site|site|home ?page)[.!]?\s*/i, "");
	text = text.replace(/^welcome to [^.!?]{1,80}[.!]\s+/i, "");
	if (text.length < 25 || boilerplate.some((pattern) => pattern.test(text))) return undefined;
	if (venueName && text.toLowerCase().replace(/\W+/g, "") === venueName.toLowerCase().replace(/\W+/g, "")) return undefined;
	return capText(text);
}

/* ----- robots.txt (RFC 9309, the subset that matters for one homepage request) ----- */

interface RobotsRule { allow: boolean; pattern: string }

/** Robots rules longer than this are ignored; paths are matched up to this length. */
export const MAX_ROBOTS_PATTERN = 200;
const MAX_ROBOTS_PATH = 2000;

/**
 * Whole-string wildcard match ("*" = any run of characters) without regular expressions: the classic
 * two-pointer glob with one backtrack point, O(pattern x text) worst case, never exponential.
 */
export function globMatch(pattern: string, text: string): boolean {
	let p = 0;
	let t = 0;
	let star = -1;
	let mark = 0;
	while (t < text.length) {
		if (p < pattern.length && pattern[p] === "*") {
			star = p;
			p += 1;
			mark = t;
		} else if (p < pattern.length && pattern[p] === text[t]) {
			p += 1;
			t += 1;
		} else if (star >= 0) {
			p = star + 1;
			mark += 1;
			t = mark;
		} else return false;
	}
	while (p < pattern.length && pattern[p] === "*") p += 1;
	return p === pattern.length;
}

/** A robots.txt path rule: prefix match, "*" wildcards, a trailing "$" anchors the end. */
export function ruleMatches(pattern: string, path: string): boolean {
	if (pattern.length > MAX_ROBOTS_PATTERN) return false;
	const target = path.slice(0, MAX_ROBOTS_PATH);
	const collapsed = pattern.replace(/\*{2,}/g, "*");
	return collapsed.endsWith("$") ? globMatch(collapsed.slice(0, -1), target) : globMatch(`${collapsed}*`, target);
}

/**
 * True when robots.txt lets {@link BOT_TOKEN} fetch `path`: the groups naming our product token, else the
 * "*" groups; the longest matching rule wins, Allow wins ties; no matching rule allows.
 */
export function robotsAllows(robotsTxt: string, path: string, token = BOT_TOKEN): boolean {
	const ours: RobotsRule[] = [];
	const star: RobotsRule[] = [];
	let groupAgents: string[] = [];
	let inRules = false;
	let ourGroupSeen = false;
	const lines = robotsTxt.slice(0, MAX_ROBOTS_BYTES).split(/\r\n|\r|\n/).slice(0, 2000);
	for (const rawLine of lines) {
		const line = rawLine.replace(/#.*$/, "").trim();
		const colon = line.indexOf(":");
		if (colon < 0) continue;
		const field = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();
		if (field === "user-agent") {
			if (inRules) { groupAgents = []; inRules = false; }
			groupAgents.push(value.toLowerCase());
		} else if (field === "allow" || field === "disallow") {
			inRules = true;
			if (!groupAgents.length || value.length > MAX_ROBOTS_PATTERN) continue;
			if (field === "disallow" && value === "") continue; // "Disallow:" allows everything
			const rule = { allow: field === "allow", pattern: value };
			if (groupAgents.includes(token)) { ourGroupSeen = true; if (ours.length < 1000) ours.push(rule); }
			if (groupAgents.includes("*") && star.length < 1000) star.push(rule);
		}
	}
	if (!ourGroupSeen) {
		// A group naming us with no rules (e.g. only "Disallow:") still takes precedence over "*".
		ourGroupSeen = lines.some((rawLine) => /^\s*user-agent\s*:\s*([^#\s]+)/i.exec(rawLine)?.[1]?.toLowerCase() === token);
	}
	const rules = ourGroupSeen ? ours : star;
	let best: RobotsRule | undefined;
	for (const rule of rules) {
		if (!ruleMatches(rule.pattern, path)) continue;
		if (!best || rule.pattern.length > best.pattern.length || (rule.pattern.length === best.pattern.length && rule.allow)) best = rule;
	}
	return best ? best.allow : true;
}

/* ----- Fetching with redirects re-validated ----- */

const botHeaders = (accept: string) => ({ "User-Agent": BOT_USER_AGENT, Accept: accept });

/**
 * GETs `url`, following at most {@link MAX_REDIRECTS} redirects by hand and re-validating every hop with
 * {@link safePublicUrl} (and `allowHop`, e.g. robots.txt). Undefined when a hop is refused or the chain is
 * too long; the response otherwise (any status).
 */
export async function fetchFollowing(
	start: URL,
	signal: AbortSignal,
	accept: string,
	allowHop: (url: URL) => Promise<boolean> = async () => true,
	ownHosts: readonly string[] = [],
): Promise<{ response: Response; url: URL } | undefined> {
	let url: URL | undefined = start;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
		if (!url || !(await allowHop(url))) return undefined;
		const response: Response = await fetch(url.toString(), { method: "GET", redirect: "manual", headers: botHeaders(accept), signal });
		if (response.status >= 300 && response.status < 400 && response.status !== 304) {
			const location = response.headers.get("Location");
			response.body?.cancel().catch(() => undefined);
			if (!location) return undefined;
			url = safePublicUrl(location, url, ownHosts);
			continue;
		}
		return { response, url };
	}
	return undefined;
}

/**
 * robots.txt for an origin: 2xx → its rules; 4xx → no rules (allowed); 5xx, network error or an unusable
 * redirect → treated as "disallow everything" (RFC 9309 §2.3.1.4).
 */
async function fetchRobots(origin: URL, signal: AbortSignal, ownHosts: readonly string[]): Promise<string | null> {
	const robotsUrl = new URL("/robots.txt", origin);
	try {
		const fetched = await fetchFollowing(robotsUrl, signal, "text/plain", undefined, ownHosts);
		if (!fetched) return null;
		const { response } = fetched;
		if (response.status >= 400 && response.status < 500) {
			response.body?.cancel().catch(() => undefined);
			return "";
		}
		if (!response.ok) {
			response.body?.cancel().catch(() => undefined);
			return null;
		}
		const { bytes } = await readCapped(response, MAX_ROBOTS_BYTES);
		return decode(bytes, response.headers.get("Content-Type"));
	} catch {
		return null;
	}
}

/* ----- Homepage meta description ----- */

export interface PageMeta {
	description?: string;
	ogDescription?: string;
	title?: string;
}

/** Meta description, og:description and <title> from (the start of) an HTML document. String parser. */
export function extractPageMeta(html: string): PageMeta {
	const meta: PageMeta = {};
	const headEnd = html.search(/<\/head\s*>|<body[\s>]/i);
	const head = headEnd >= 0 ? html.slice(0, headEnd) : html;
	let index = 0;
	for (let count = 0; count < 300; count += 1) {
		const start = head.indexOf("<meta", index);
		if (start < 0) break;
		const end = head.indexOf(">", start);
		if (end < 0) break;
		const tag = head.slice(start + 5, Math.min(end, start + 4000));
		index = end + 1;
		const attributes: Record<string, string> = {};
		for (const match of tag.matchAll(/([a-zA-Z:_-]{1,40})\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
			attributes[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? "";
		}
		const name = (attributes.name ?? attributes.property ?? "").toLowerCase();
		if (name === "description" && meta.description === undefined) meta.description = attributes.content;
		if (name === "og:description" && meta.ogDescription === undefined) meta.ogDescription = attributes.content;
	}
	const title = /<title[^>]*>([^<]{1,300})<\/title>/i.exec(head);
	if (title) meta.title = title[1];
	return meta;
}

/** The parts of an HTMLRewriter element / text chunk the handlers use (a test seam). */
export interface MetaElementLike { getAttribute(name: string): string | null }
export interface TextChunkLike { text: string }

/**
 * HTMLRewriter handlers matching {@link extractPageMeta}: only `<meta>` and `<title>` inside `<head>`.
 * Exposed so tests exercise the production selectors and handler logic without the Workers runtime.
 */
export function pageMetaHandlers(meta: PageMeta): {
	meta: { selector: string; element: (element: MetaElementLike) => void };
	title: { selector: string; text: (chunk: TextChunkLike) => void };
} {
	return {
		meta: {
			selector: "head meta",
			element(element) {
				const name = (element.getAttribute("name") ?? element.getAttribute("property") ?? "").toLowerCase();
				const content = element.getAttribute("content") ?? "";
				if (name === "description" && meta.description === undefined) meta.description = content.slice(0, 4000);
				if (name === "og:description" && meta.ogDescription === undefined) meta.ogDescription = content.slice(0, 4000);
			},
		},
		title: {
			selector: "head > title",
			text(chunk) {
				if ((meta.title ?? "").length < 300) meta.title = `${meta.title ?? ""}${chunk.text}`.slice(0, 300);
			},
		},
	};
}

/** Same as {@link extractPageMeta}, streamed through HTMLRewriter in the Workers runtime. */
async function extractPageMetaRewriter(bytes: Uint8Array, contentType: string): Promise<PageMeta> {
	const meta: PageMeta = {};
	const handlers = pageMetaHandlers(meta);
	const rewriter = new HTMLRewriter()
		.on(handlers.meta.selector, { element: (element) => handlers.meta.element(element) })
		.on(handlers.title.selector, { text: (chunk) => handlers.title.text(chunk) });
	await rewriter.transform(new Response(bytes, { headers: { "Content-Type": contentType } })).arrayBuffer();
	return meta;
}

export interface WebsiteDescription {
	/** Cleaned description (meta description, else og:description), when usable. */
	text?: string;
	/** The final page URL (after redirects). */
	url: string;
}

/**
 * The venue homepage's description. Undefined when the URL is unsafe, robots.txt disallows us, the
 * page isn't HTML, or anything fails. Never throws. Bounded: one homepage, ≤ 3 redirects, a robots.txt per
 * origin visited, {@link WEBSITE_TIMEOUT_MS} overall, {@link MAX_PAGE_BYTES} read.
 */
export async function fetchWebsiteDescription(
	website: string,
	venueName: string,
	parentSignal?: AbortSignal,
	ownHosts: readonly string[] = [],
): Promise<WebsiteDescription | undefined> {
	const start = safePublicUrl(website, undefined, ownHosts);
	if (!start) return undefined;
	const homepage = new URL("/", start); // the homepage, whatever page the listing linked to
	const signal = parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(WEBSITE_TIMEOUT_MS)]) : AbortSignal.timeout(WEBSITE_TIMEOUT_MS);
	const robotsByOrigin = new Map<string, string | null>();
	const allowHop = async (url: URL) => {
		if (!robotsByOrigin.has(url.origin)) {
			if (robotsByOrigin.size >= MAX_REDIRECTS + 1) return false;
			robotsByOrigin.set(url.origin, await fetchRobots(url, signal, ownHosts));
		}
		const robots = robotsByOrigin.get(url.origin);
		return robots !== null && robots !== undefined && robotsAllows(robots, url.pathname + url.search);
	};
	try {
		const fetched = await fetchFollowing(homepage, signal, "text/html,application/xhtml+xml;q=0.9", allowHop, ownHosts);
		if (!fetched || !fetched.response.ok) {
			fetched?.response.body?.cancel().catch(() => undefined);
			return undefined;
		}
		const contentType = fetched.response.headers.get("Content-Type") ?? "";
		if (!/^\s*(?:text\/html|application\/xhtml\+xml)/i.test(contentType)) {
			fetched.response.body?.cancel().catch(() => undefined);
			return undefined;
		}
		const { bytes } = await readCapped(fetched.response, MAX_PAGE_BYTES);
		const meta = typeof HTMLRewriter === "undefined"
			? extractPageMeta(decode(bytes, contentType))
			: await extractPageMetaRewriter(bytes, contentType);
		const text = cleanDescription(meta.description, venueName) ?? cleanDescription(meta.ogDescription, venueName);
		return { ...(text ? { text } : {}), url: fetched.url.toString() };
	} catch {
		return undefined;
	}
}

/* ----- Wikipedia (CC BY-SA) ----- */

export const WIKI_TIMEOUT_MS = 4_000;
const MAX_WIKI_BYTES = 64 * 1024;

async function getWikiJson(url: string, signal: AbortSignal): Promise<unknown> {
	const response = await fetch(url, { headers: botHeaders("application/json"), signal, redirect: "follow" });
	if (!response.ok) {
		response.body?.cancel().catch(() => undefined);
		return undefined;
	}
	const { bytes, truncated } = await readCapped(response, MAX_WIKI_BYTES);
	if (truncated) return undefined;
	try {
		return JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		return undefined;
	}
}

export interface WikipediaSummary {
	text: string;
	/** The article URL (attribution link). */
	url: string;
}

/** Parses an OSM `wikipedia` tag ("en:Title" or "Title"). */
export function parseWikipediaTag(tag: unknown): { lang: string; title: string } | undefined {
	if (typeof tag !== "string") return undefined;
	const match = /^(?:([a-z]{2,3}(?:-[a-z]{2,8})?):)?(.{1,250})$/.exec(tag.trim());
	if (!match || /[\p{Cc}#<>[\]{}|]/u.test(match[2])) return undefined;
	return { lang: match[1] ?? "en", title: match[2].trim() };
}

export const isWikidataId = (value: unknown): value is string => typeof value === "string" && /^Q[1-9]\d{0,11}$/.test(value);

/**
 * The article's lead summary (REST page summary `extract`), preferring English: an English `wikipedia`
 * tag, else Wikidata's enwiki sitelink, else the tagged language. Never throws.
 */
export async function fetchWikipediaSummary(tags: { wikipedia?: unknown; wikidata?: unknown }, parentSignal?: AbortSignal): Promise<WikipediaSummary | undefined> {
	const signal = parentSignal ? AbortSignal.any([parentSignal, AbortSignal.timeout(WIKI_TIMEOUT_MS)]) : AbortSignal.timeout(WIKI_TIMEOUT_MS);
	try {
		let article = parseWikipediaTag(tags.wikipedia);
		if ((!article || article.lang !== "en") && isWikidataId(tags.wikidata)) {
			const data = await getWikiJson(`https://www.wikidata.org/w/api.php?${new URLSearchParams({
				action: "wbgetentities", ids: tags.wikidata, props: "sitelinks", sitefilter: "enwiki", format: "json",
			})}`, signal);
			const entity = isRecord(data) && isRecord(data.entities) ? data.entities[tags.wikidata] : undefined;
			const title = isRecord(entity) && isRecord(entity.sitelinks) && isRecord(entity.sitelinks.enwiki) ? entity.sitelinks.enwiki.title : undefined;
			const parsed = typeof title === "string" ? parseWikipediaTag(title) : undefined;
			if (parsed) article = { lang: "en", title: parsed.title };
		}
		if (!article) return undefined;
		const path = encodeURIComponent(article.title.replace(/ /g, "_"));
		const host = `https://${article.lang}.wikipedia.org`;
		const summary = await getWikiJson(`${host}/api/rest_v1/page/summary/${path}?redirect=true`, signal);
		if (!isRecord(summary) || summary.type === "disambiguation" || typeof summary.extract !== "string") return undefined;
		const text = capText(plainText(summary.extract));
		if (text.length < 25) return undefined;
		const pageUrl = isRecord(summary.content_urls) && isRecord(summary.content_urls.desktop) ? summary.content_urls.desktop.page : undefined;
		const url = typeof pageUrl === "string" && pageUrl.startsWith(`${host}/wiki/`) && pageUrl.length <= 500 ? pageUrl : `${host}/wiki/${path}`;
		return { text, url };
	} catch {
		return undefined;
	}
}
