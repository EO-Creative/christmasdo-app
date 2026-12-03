/**
 * Party authentication helpers.
 *
 * - Organiser (admin): party creation returns a random admin token exactly once. Only its SHA-256 hex
 *   digest is stored. Requests prove admin rights with the `X-Party-Admin: <token>` header.
 * - Member: the browser's random id (the localStorage voter id) is sent as `X-Browser-Id: <uuid>` and
 *   matched against `party_members.browser_id`. This is lightweight, link-based identity, not sign-in.
 *
 * All `require*` helpers throw a Hono HTTPException carrying a `{ error }` JSON response, so route
 * handlers can simply `const member = await requireMember(c, partyId);`.
 */
import type { Context } from "hono";
import type { AppEnv } from "../types.ts";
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

/** True when the request carries the party's admin token. Never throws for a bad or missing token. */
export async function isAdmin(c: Context<AppEnv>, party: Pick<PartyRow, "admin_token_hash">): Promise<boolean> {
	const token = c.req.header(ADMIN_HEADER);
	if (!isValidAdminToken(token)) return false;
	return timingSafeEqual(await hashToken(token), party.admin_token_hash);
}

/** Loads the party and requires a valid `X-Party-Admin` token: 400/404 for the party, 403 otherwise. */
export async function requireAdmin(c: Context<AppEnv>, partyId: string): Promise<PartyRow> {
	const party = await requireParty(c, partyId);
	if (!(await isAdmin(c, party))) throw apiError(403, "Only the organiser can do that. Open the organiser link on this device.");
	return party;
}

/**
 * The `party_members` row for the calling browser, or `undefined` if it has not joined (or sent no id).
 * A browser belongs to a member either as the member's own `browser_id` or as an extra device in
 * `member_devices` (e.g. the organiser's second device, 0012).
 */
export async function getMember(c: Context<AppEnv>, partyId: string): Promise<PartyMemberRow | undefined> {
	const browserId = getBrowserId(c);
	if (!browserId || !isValidUuid(partyId)) return undefined;
	return findMemberByBrowser(requireDb(c), partyId, browserId);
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
