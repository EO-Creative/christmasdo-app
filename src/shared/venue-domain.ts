/**
 * Email-domain verification for venue claims.
 *
 * A claim is approved automatically when the claimant's email address is at the venue website's
 * registrable domain ("owner@thekingsarms.co.uk" for https://www.thekingsarms.co.uk/menu). Free webmail
 * providers and shared website platforms (Facebook pages, Wix sites, …) never match, and lookalikes such
 * as "kingsarms.co.uk.evil.com" compare by their real registrable domain (evil.com), so they don't either.
 *
 * The public-suffix handling is deliberately small (common multi-label suffixes, mostly UK/Commonwealth).
 * An unknown suffix errs towards a *longer* registrable domain, which only makes matches rarer, never
 * looser — everything else goes to manual review.
 */

/** Two-label public suffixes: the registrable domain is the label before them plus the suffix. */
const multiLabelSuffixes = new Set([
	"co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "net.uk", "sch.uk", "ac.uk", "gov.uk", "nhs.uk", "police.uk", "mod.uk",
	"com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au",
	"co.nz", "org.nz", "net.nz", "ac.nz", "govt.nz",
	"co.za", "org.za", "web.za", "co.in", "net.in", "org.in", "firm.in",
	"com.sg", "com.hk", "com.my", "com.br", "com.mx", "com.ar", "com.tr", "com.cn", "com.tw",
	"co.jp", "ne.jp", "or.jp", "co.kr", "co.il", "co.ke", "com.ng", "com.ph",
	"gov.ie", "gov.im", "co.im", "org.im", "gov.je", "co.je", "org.je", "gov.gg", "co.gg", "org.gg",
]);

/**
 * Free/consumer email providers: anyone can get an address there, so it proves nothing about a venue.
 * Compared by registrable domain.
 */
export const FREE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
	"gmail.com", "googlemail.com", "outlook.com", "outlook.co.uk", "hotmail.com", "hotmail.co.uk", "live.com", "live.co.uk",
	"msn.com", "windowslive.com", "yahoo.com", "yahoo.co.uk", "ymail.com", "rocketmail.com", "icloud.com", "me.com", "mac.com",
	"proton.me", "protonmail.com", "protonmail.ch", "pm.me", "aol.com", "aol.co.uk", "aim.com", "gmx.com", "gmx.co.uk",
	"gmx.net", "gmx.de", "mail.com", "email.com", "zoho.com", "zohomail.com", "yandex.com", "yandex.ru", "mail.ru", "inbox.ru",
	"btinternet.com", "btopenworld.com", "sky.com", "virginmedia.com", "blueyonder.co.uk", "ntlworld.com", "talktalk.net",
	"tiscali.co.uk", "plus.net", "fastmail.com", "fastmail.fm", "hey.com", "tutanota.com", "tutanota.de", "tuta.io", "tuta.com",
	"qq.com", "163.com", "126.com", "web.de", "orange.fr", "free.fr", "laposte.net", "libero.it", "seznam.cz", "wp.pl",
	"onet.pl", "o2.pl", "hushmail.com", "mailfence.com", "posteo.de", "duck.com", "skiff.com", "startmail.com",
	"mailinator.com", "guerrillamail.com", "10minutemail.com", "yopmail.com", "sharklasers.com", "example.com", "example.org",
]);

/**
 * Website hosts shared by many businesses: a venue whose "website" is a page on one of these proves
 * nothing about an email at that domain. Compared by registrable domain.
 */
export const SHARED_WEBSITE_DOMAINS: ReadonlySet<string> = new Set([
	"facebook.com", "fb.com", "instagram.com", "twitter.com", "x.com", "tiktok.com", "linkedin.com", "youtube.com",
	"linktr.ee", "google.com", "business.site", "goo.gl", "g.page", "wixsite.com", "wix.com", "squarespace.com",
	"wordpress.com", "blogspot.com", "weebly.com", "webflow.io", "github.io", "netlify.app", "vercel.app", "pages.dev",
	"workers.dev", "carrd.co", "godaddysites.com", "jimdo.com", "jimdofree.com", "site123.me", "tripadvisor.com",
	"tripadvisor.co.uk", "yelp.com", "yelp.co.uk", "opentable.com", "opentable.co.uk", "designmynight.com", "resdiary.com",
	"sevenrooms.com", "toasttab.com", "square.site", "ueniweb.com", "bit.ly", "tinyurl.com", "ticketsource.co.uk",
	"eventbrite.com", "eventbrite.co.uk", "skiddle.com", "greeneking.co.uk", "jdwetherspoon.com", "wetherspoon.co.uk",
	"mitchellsandbutlers.co.uk", "stonegategroup.co.uk", "marstons.co.uk", "admiraltaverns.co.uk",
]);

const labelPattern = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/** A lower-cased hostname, or undefined for IP addresses, single labels and malformed names. */
export function normaliseHostname(value: string): string | undefined {
	const host = value.trim().toLowerCase().replace(/\.$/, "");
	if (!host || host.length > 253) return undefined;
	const labels = host.split(".");
	if (labels.length < 2 || !labels.every((label) => labelPattern.test(label))) return undefined;
	if (/^\d+$/.test(labels.at(-1)!)) return undefined; // IPv4 address (or a numeric TLD, which doesn't exist)
	return host;
}

/** "www.kings-arms.co.uk" → "kings-arms.co.uk"; "mail.example.com" → "example.com". */
export function registrableDomain(hostname: string): string | undefined {
	const host = normaliseHostname(hostname);
	if (!host) return undefined;
	const labels = host.split(".");
	const lastTwo = labels.slice(-2).join(".");
	if (multiLabelSuffixes.has(lastTwo)) return labels.length >= 3 ? labels.slice(-3).join(".") : undefined;
	return lastTwo;
}

/**
 * The registrable domain of a venue website ("https://www.kingsarms.co.uk/menu", "kingsarms.co.uk"),
 * or undefined when it is not an http(s) URL on a real domain.
 */
export function websiteRegistrableDomain(website: string | null | undefined): string | undefined {
	if (!website) return undefined;
	const text = website.trim();
	if (!text || text.length > 300) return undefined;
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
	} catch {
		return undefined;
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
	if (url.username || url.password) return undefined; // "https://kingsarms.co.uk@evil.com" tricks
	return registrableDomain(url.hostname);
}

/** The registrable domain of an email address's domain part, or undefined. */
export function emailRegistrableDomain(email: string): string | undefined {
	const at = email.lastIndexOf("@");
	if (at < 1) return undefined;
	return registrableDomain(email.slice(at + 1));
}

export function isFreeEmailDomain(email: string): boolean {
	const domain = emailRegistrableDomain(email);
	const host = normaliseHostname(email.slice(email.lastIndexOf("@") + 1));
	return !domain || FREE_EMAIL_DOMAINS.has(domain) || (host !== undefined && FREE_EMAIL_DOMAINS.has(host));
}

/**
 * True when `email` is at the same registrable domain as `website` and neither is a free email
 * provider or a shared website platform. The only rule for automatic claim approval.
 */
export function emailMatchesWebsite(email: string, website: string | null | undefined): boolean {
	const websiteDomain = websiteRegistrableDomain(website);
	const emailDomain = emailRegistrableDomain(email);
	if (!websiteDomain || !emailDomain) return false;
	if (isFreeEmailDomain(email) || FREE_EMAIL_DOMAINS.has(websiteDomain) || SHARED_WEBSITE_DOMAINS.has(websiteDomain)) return false;
	return websiteDomain === emailDomain;
}
