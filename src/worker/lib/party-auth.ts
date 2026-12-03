/**
 * Party authentication helpers.
 *
 * - Organiser (admin): the signed-in account in `parties.organiser_user_id` (0013; creating a party
 *   requires signing in). Legacy parties (organiser_user_id NULL) still accept the random admin token
 *   their creation returned, sent as `X-Party-Admin: <token>` (only its SHA-256 is stored), until the
 *   organiser claims the party with their account, which rotates the token to an unusable value.
 * - Member: resolved in order from the signed-in account's membership (`party_members.user_id`), then
 *   the browser's random id (`X-Browser-Id: <uuid>`, the localStorage voter id) matched against
 *   `party_members.browser_id` or `member_devices`. Browser ids are lightweight, link-based identity.
 *
 * All `require*` helpers throw a Hono HTTPException carrying a `{ error }` JSON response, so route
 * handlers can simply `const member = await requireMember(c, partyId);`.
 */
import type { Context } from "hono";
import type { AppEnv } from "../types.ts";
import { getSessionUser } from "./auth.ts";
import { apiError, requireDb } from "./http.ts";
import { loadParty, type PartyMemberRow, type PartyRow } from "./parties.ts";
import { isValidUuid } from "./validation.ts";

export const ADMIN_HEADER = "X-Party-Admin";
export const BROWSER_HEADER = "X-Browser-Id";
const adminTokenPattern = /^[\w-]{43}$/;

/** 32 random bytes as unpadded base64url (43 characters). */
export function generateAdminToken(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isValidAdminToken(value: unknown): value is string {
	return typeof value === "string" && adminTokenPattern.test(value);
}

/** Lower-case SHA-256 hex digest of the token. */
export async function hashToken(token: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
	return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Compares two strings without short-circuiting on the first difference. */
export function timingSafeEqual(first: string, second: string): boolean {
	let difference = first.length ^ second.length;
	const length = Math.max(first.length, second.length);
	for (let index = 0; index < length; index++) {
		difference |= (first.charCodeAt(index) || 0) ^ (second.charCodeAt(index) || 0);
	}
	return difference === 0;
}

/**
 * The caller's browser id from `X-Browser-Id`, or `undefined` when absent.
 * Throws 400 when the header is present but is not a v4 UUID.
 */
export function getBrowserId(c: Context<AppEnv>): string | undefined {
	const header = c.req.header(BROWSER_HEADER);
	if (header === undefined || header === "") return undefined;
	if (!isValidUuid(header)) throw apiError(400, "The browser identity is invalid.");
	return header.toLowerCase();
}

/** Like {@link getBrowserId} but throws 400 when the header is missing. */
export function requireBrowserId(c: Context<AppEnv>): string {
	const browserId = getBrowserId(c);
	if (!browserId) throw apiError(400, "A browser identity (X-Browser-Id) is required.");
	return browserId;
}

/** Loads a party or throws 400 (malformed id) / 404 (unknown id). */
export async function requireParty(c: Context<AppEnv>, partyId: string): Promise<PartyRow> {
	if (!isValidUuid(partyId)) throw apiError(400, "This party link is invalid.");
	const party = await loadParty(requireDb(c), partyId);
	if (!party) throw apiError(404, "This party could not be found.");
	return party;
}

/** True when the request carries a valid legacy `X-Party-Admin` token for the party. */
export async function hasLegacyAdminToken(c: Context<AppEnv>, party: Pick<PartyRow, "admin_token_hash">): Promise<boolean> {
	const token = c.req.header(ADMIN_HEADER);
	if (!isValidAdminToken(token)) return false;
	return timingSafeEqual(await hashToken(token), party.admin_token_hash);
}

/**
 * True when the caller organises the party: the signed-in organiser account, or, for a legacy party
 * nobody has claimed yet, a valid `X-Party-Admin` token. Never throws.
 */
export async function isAdmin(
	c: Context<AppEnv>, party: Pick<PartyRow, "admin_token_hash" | "organiser_user_id">,
): Promise<boolean> {
	if (party.organiser_user_id) {
		const user = await getSessionUser(c);
		return user !== null && user.id === party.organiser_user_id;
	}
	return hasLegacyAdminToken(c, party);
}

/** Loads the party and requires the organiser (see {@link isAdmin}): 400/404 for the party, 403 otherwise. */
export async function requireAdmin(c: Context<AppEnv>, partyId: string): Promise<PartyRow> {
	const party = await requireParty(c, partyId);
	if (!(await isAdmin(c, party))) {
		throw apiError(403, party.organiser_user_id
			? "Only the organiser can do that. Sign in with the organiser’s account."
			: "Only the organiser can do that. Open the organiser link on this device.");
	}
	return party;
}

/**
 * The caller's `party_members` row, or `undefined` if they have not joined (or sent no identity).
 * Resolution order:
 *   1. the signed-in account's membership in this party (`party_members.user_id`, 0013), on any device;
 *   2. the browser: the member's own `browser_id` or an extra device in `member_devices` (0012).
 * While signed in, a browser match that belongs to a *different* account is ignored (a shared
 * computer must not act as someone else). A browser match with no account is returned but never
 * linked silently: linking happens through joining or a sign-in link.
 */
export async function getMember(c: Context<AppEnv>, partyId: string): Promise<PartyMemberRow | undefined> {
	const browserId = getBrowserId(c);
	if (!isValidUuid(partyId)) return undefined;
	const user = await getSessionUser(c);
	return resolveMember(requireDb(c), partyId, user?.id, browserId);
}

/**
 * The one member-resolution rule (used by {@link getMember} and shortlist votes): the account's own
 * membership, else the browser's, ignoring a browser row that belongs to a different signed-in account.
 */
export async function resolveMember(
	db: D1Database, partyId: string, userId: string | undefined, browserId: string | undefined,
): Promise<PartyMemberRow | undefined> {
	if (userId) {
		const own = await findMemberByUser(db, partyId, userId);
		if (own) return own;
	}
	if (!browserId) return undefined;
	const byBrowser = await findMemberByBrowser(db, partyId, browserId);
	if (byBrowser && userId && byBrowser.user_id && byBrowser.user_id !== userId) return undefined;
	return byBrowser;
}

/** The account's membership in a party, if any. */
export async function findMemberByUser(db: D1Database, partyId: string, userId: string): Promise<PartyMemberRow | undefined> {
	const row = await db.prepare("SELECT * FROM party_members WHERE party_id = ? AND user_id = ?")
		.bind(partyId, userId).first<PartyMemberRow>();
	return row ?? undefined;
}

/** The member a browser id belongs to within a party (own browser_id or a linked device). */
export async function findMemberByBrowser(db: D1Database, partyId: string, browserId: string): Promise<PartyMemberRow | undefined> {
	const row = await db.prepare(`
		SELECT * FROM party_members
		WHERE party_id = ? AND (browser_id = ?
			OR id = (SELECT member_id FROM member_devices WHERE party_id = ? AND browser_id = ?))
		ORDER BY browser_id = ? DESC
		LIMIT 1
	`).bind(partyId, browserId, partyId, browserId, browserId).first<PartyMemberRow>();
	return row ?? undefined;
}

/** The caller's membership, or throws 400/404 for a bad party and 403 when this browser has not joined. */
export async function requireMember(c: Context<AppEnv>, partyId: string): Promise<PartyMemberRow> {
	const member = await getMember(c, partyId);
	if (member) return member;
	await requireParty(c, partyId);
	throw apiError(403, "Join this party first.");
}
