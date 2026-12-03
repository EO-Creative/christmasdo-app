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
 * Reads an organiser token from `#admin=<token>[&member=<memberId>]` (the "organiser link"), stores
 * the token and strips the hash from the address bar so it is not bookmarked or shared by accident.
 * Returns the organiser's member id when the link carries one (this device should be linked to it).
 */
export function consumeAdminHash(partyId: string): string | undefined {
	const match = /^#admin=([\w-]{43})(?:&member=([\da-f-]{36}))?$/i.exec(window.location.hash);
	if (!match) return undefined;
	setAdminToken(partyId, match[1]);
	window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
	return match[2] && isUuid(match[2]) ? match[2].toLowerCase() : undefined;
}

/* ----- Party draft (kept while a signed-out organiser signs in) ----- */

export interface PartyDraft {
	partyName: string;
	yourName: string;
	eventDate: string;
	area: string;
	areaLat: number | null;
	areaLon: number | null;
	budget: string;
	savedAt: number;
}

const draftKey = "christmasdo-party-draft";
/** A draft older than this is ignored (the magic link itself expires after 15 minutes). */
const draftMaxAgeMs = 24 * 60 * 60 * 1000;

function isPartyDraft(value: unknown): value is PartyDraft {
	if (!value || typeof value !== "object") return false;
	const draft = value as Record<string, unknown>;
	return ["partyName", "yourName", "eventDate", "area", "budget"].every((key) => typeof draft[key] === "string") &&
		typeof draft.savedAt === "number" &&
		(draft.areaLat === null || typeof draft.areaLat === "number") && (draft.areaLon === null || typeof draft.areaLon === "number");
}

export function getPartyDraft(): PartyDraft | undefined {
	const draft = readJsonStorage(draftKey, isPartyDraft);
	return draft && Date.now() - draft.savedAt < draftMaxAgeMs ? draft : undefined;
}

export function savePartyDraft(draft: Omit<PartyDraft, "savedAt"> | null): void {
	writeStorage(draftKey, draft ? JSON.stringify({ ...draft, savedAt: Date.now() }) : null);
}

/* ----- Account hints ----- */

const accountPartyKey = (partyId: string) => `christmasdo-account-party:${partyId}`;

/** This browser has used the party while signed in (so after signing out, suggest signing in again). */
export function rememberAccountParty(partyId: string): void {
	writeStorage(accountPartyKey(partyId), "1");
}

export function hasAccountParty(partyId: string): boolean {
	return readStorage(accountPartyKey(partyId)) === "1";
}

/** Per-tab acknowledgements (sessionStorage): banners the person has answered for a party. */
export function readSessionFlag(key: string): boolean {
	try {
		return window.sessionStorage.getItem(`christmasdo-${key}`) === "1";
	} catch {
		return false;
	}
}

export function writeSessionFlag(key: string): void {
	try {
		window.sessionStorage.setItem(`christmasdo-${key}`, "1");
	} catch {
		// Storage unavailable: the banner simply shows again next time.
	}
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
