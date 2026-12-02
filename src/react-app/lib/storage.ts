/**
 * localStorage access that never throws (private mode, blocked storage, quota).
 * Keys are all prefixed `christmasdo-`.
 */

export function readStorage(key: string): string | null {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

export function writeStorage(key: string, value: string | null): void {
	try {
		if (value === null) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch {
		// Storage unavailable: the value simply is not remembered.
	}
}

export function readJsonStorage<T>(key: string, isValid: (value: unknown) => value is T): T | undefined {
	const raw = readStorage(key);
	if (!raw) return undefined;
	try {
		const value: unknown = JSON.parse(raw);
		return isValid(value) ? value : undefined;
	} catch {
		return undefined;
	}
}

/* ----- Browser identity (also the shared-search voter id) ----- */

const browserIdKey = "christmasdo-voter-id";
const uuidPattern = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
let fallbackBrowserId: string | undefined;

export function isUuid(value: unknown): value is string {
	return typeof value === "string" && uuidPattern.test(value);
}

/**
 * This browser's random id. Sent as `X-Browser-Id` for party membership and as `voterId` for
 * shortlist votes. Not a verified identity.
 */
export function getBrowserId(): string {
	const existing = readStorage(browserIdKey);
	if (existing && isUuid(existing)) return existing;
	const created = window.crypto.randomUUID();
	writeStorage(browserIdKey, created);
	if (readStorage(browserIdKey) === created) return created;
	fallbackBrowserId ??= created;
	return fallbackBrowserId;
}

/* ----- Organiser (admin) tokens ----- */

const adminKey = (partyId: string) => `christmasdo-admin:${partyId}`;
const adminTokenPattern = /^[\w-]{43}$/;

export function getAdminToken(partyId: string): string | undefined {
	const token = readStorage(adminKey(partyId));
	return token && adminTokenPattern.test(token) ? token : undefined;
}

export function setAdminToken(partyId: string, token: string | null): void {
	writeStorage(adminKey(partyId), token && adminTokenPattern.test(token) ? token : null);
}

/**
 * Reads an organiser token from `#admin=<token>` (the "organiser link"), stores it and strips it
 * from the address bar so it is not bookmarked or shared by accident.
 */
export function consumeAdminHash(partyId: string): void {
	const match = /^#admin=([\w-]{43})$/.exec(window.location.hash);
	if (!match) return;
	setAdminToken(partyId, match[1]);
	window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}

/* ----- Recently viewed parties ----- */

export interface RecentParty {
	id: string;
	name: string;
	eventDate: string | null;
	viewedAt: number;
}

const recentKey = "christmasdo-recent-parties";
const maxRecent = 8;

function isRecentPartyList(value: unknown): value is RecentParty[] {
	return Array.isArray(value) && value.every((item) => item && typeof item === "object" &&
		isUuid(item.id) && typeof item.name === "string" && typeof item.viewedAt === "number" &&
		(item.eventDate === null || typeof item.eventDate === "string"));
}

export function getRecentParties(): RecentParty[] {
	return (readJsonStorage(recentKey, isRecentPartyList) ?? []).sort((a, b) => b.viewedAt - a.viewedAt);
}

export function rememberParty(party: Omit<RecentParty, "viewedAt">): void {
	const others = getRecentParties().filter((item) => item.id !== party.id);
	writeStorage(recentKey, JSON.stringify([{ ...party, viewedAt: Date.now() }, ...others].slice(0, maxRecent)));
}

export function forgetParty(partyId: string): void {
	writeStorage(recentKey, JSON.stringify(getRecentParties().filter((item) => item.id !== partyId)));
}
