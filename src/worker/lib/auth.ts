/**
 * Accounts and sessions (migrations/0013_auth.sql).
 *
 * - Sign-in is passwordless: POST /api/auth/magic-link emails a single-use link (15 minutes); POST
 *   /api/auth/verify consumes it and starts a session.
 * - Tokens are 32 random bytes (base64url). Only their SHA-256 hex is stored, for links and sessions.
 * - The session token lives in the `__Host-cd_session` cookie (HttpOnly, Secure, SameSite=Lax, Path=/),
 *   valid for 30 days and extended at most once a day while used.
 * - `getSessionUser(c)` is cached per request, so `getMember` and `isAdmin` share one lookup.
 *
 * Emails are personal data: only the owner ever sees theirs (GET /api/auth/me). Never log emails or
 * tokens.
 */
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../types.ts";
import { apiError } from "./http.ts";
import { generateAdminToken, hashToken } from "./party-auth.ts";

export const SESSION_COOKIE = "__Host-cd_session";
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** Sliding expiry: a used session is extended at most this often. */
export const SESSION_REFRESH_MS = 24 * 60 * 60 * 1000;
export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000;
export const MAX_EMAIL_LENGTH = 254;

const tokenPattern = /^[\w-]{43}$/;
// Pragmatic: something@something.tld, no spaces, no control characters, no quotes or angle brackets.
const emailPattern = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\].]{2,}$/;

export interface SessionUser {
	id: string;
	email: string;
	display_name: string | null;
	/** SHA-256 of the session token that authenticated this request. */
	session_hash: string;
}

/** Public account shape for the signed-in user only. */
export interface UserDto {
	id: string;
	email: string;
	displayName: string | null;
}

export function toUserDto(user: Pick<SessionUser, "id" | "email" | "display_name">): UserDto {
	return { id: user.id, email: user.email, displayName: user.display_name };
}

/** 32 random bytes as unpadded base64url (43 characters). */
export function generateToken(): string {
	return generateAdminToken();
}

export function isValidToken(value: unknown): value is string {
	return typeof value === "string" && tokenPattern.test(value);
}

/** Lower-cases and trims an email, or returns undefined when it is not a plausible address. */
export function normaliseEmail(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const email = value.trim().toLowerCase();
	if (email.length < 3 || email.length > MAX_EMAIL_LENGTH || !emailPattern.test(email)) return undefined;
	return email;
}

/**
 * A same-origin relative path to return to after signing in, or undefined when unusable. Rejects
 * absolute and protocol-relative URLs (`https://…`, `//evil`, `/\evil`), control characters and paths
 * that don't start with a single "/".
 */
export function safeReturnTo(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length === 0 || value.length > 500) return undefined;
	if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return undefined;
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;
	let url: URL;
	try {
		url = new URL(value, "https://return-to.invalid");
	} catch {
		return undefined;
	}
	if (url.origin !== "https://return-to.invalid") return undefined;
	return `${url.pathname}${url.search}${url.hash}`;
}

function sessionCookieOptions(maxAgeSeconds: number) {
	return { path: "/", secure: true, httpOnly: true, sameSite: "Lax", maxAge: maxAgeSeconds } as const;
}

export function setSessionCookie(c: Context<AppEnv>, token: string): void {
	setCookie(c, SESSION_COOKIE, token, sessionCookieOptions(Math.floor(SESSION_TTL_MS / 1000)));
}

export function clearSessionCookie(c: Context<AppEnv>): void {
	deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true, httpOnly: true, sameSite: "Lax" });
}

function readSessionToken(c: Context<AppEnv>): string | undefined {
	const token = getCookie(c, SESSION_COOKIE);
	return isValidToken(token) ? token : undefined;
}

async function lookupSession(c: Context<AppEnv>): Promise<SessionUser | null> {
	const token = readSessionToken(c);
	const db = c.env.DB;
	if (!token || !db) return null;
	const tokenHash = await hashToken(token);
	const now = Date.now();
	let row: (Omit<SessionUser, "session_hash"> & { last_seen_at: number }) | null;
	try {
		row = await db.prepare(`
			SELECT u.id, u.email, u.display_name, s.last_seen_at FROM sessions s JOIN users u ON u.id = s.user_id
			WHERE s.token_hash = ? AND s.expires_at > ?
		`).bind(tokenHash, now).first();
	} catch (error) {
		console.error("auth: session lookup failed", error instanceof Error ? error.message : "");
		return null;
	}
	if (!row) return null;
	if (now - row.last_seen_at >= SESSION_REFRESH_MS) {
		// Sliding expiry, at most daily: extend the row and the cookie.
		await db.prepare("UPDATE sessions SET expires_at = ?, last_seen_at = ? WHERE token_hash = ?")
			.bind(now + SESSION_TTL_MS, now, tokenHash).run();
		setSessionCookie(c, token);
	}
	return { id: row.id, email: row.email, display_name: row.display_name, session_hash: tokenHash };
}

/** The signed-in user for this request, or null (no/invalid/expired session). Never throws. */
export function getSessionUser(c: Context<AppEnv>): Promise<SessionUser | null> {
	let pending = c.get("session");
	if (!pending) {
		pending = lookupSession(c);
		c.set("session", pending);
	}
	return pending;
}

/** The signed-in user, or throws 401 `{ error }`. */
export async function requireUser(c: Context<AppEnv>, message = "Please sign in first."): Promise<SessionUser> {
	const user = await getSessionUser(c);
	if (!user) throw apiError(401, message);
	return user;
}

/* ----- Login nonce: binds a magic link to the browser that asked for it ----- */

export const LOGIN_COOKIE = "__Host-cd_login";
export const LOGIN_NONCE_TTL_MS = 20 * 60 * 1000;

/**
 * The browser's login nonce, set (or refreshed) when it requests a link. Its hash is stored on the
 * link; verifying from the same browser proves the requester and the clicker are the same person, so
 * only then may a membership be linked. Reuses an existing nonce so several pending links stay valid.
 */
export function issueLoginNonce(c: Context<AppEnv>): string {
	const existing = getCookie(c, LOGIN_COOKIE);
	const nonce = isValidToken(existing) ? existing : generateToken();
	setCookie(c, LOGIN_COOKIE, nonce, { path: "/", secure: true, httpOnly: true, sameSite: "Lax", maxAge: Math.floor(LOGIN_NONCE_TTL_MS / 1000) });
	return nonce;
}

/** SHA-256 of this browser's login nonce cookie, or undefined. */
export async function loginNonceHash(c: Context<AppEnv>): Promise<string | undefined> {
	const nonce = getCookie(c, LOGIN_COOKIE);
	return isValidToken(nonce) ? hashToken(nonce) : undefined;
}

/** "m•••@example.com": enough to recognise your own address, not to read someone else's. */
export function maskEmail(email: string): string {
	const at = email.lastIndexOf("@");
	return `${email.slice(0, 1)}•••${email.slice(at)}`;
}

/* ----- Rate-limit keys ----- */

/**
 * The mailbox an address really delivers to, for rate limiting only: lower-cased, "+tag" removed,
 * and for Gmail dots removed (googlemail.com = gmail.com). Never stored raw.
 */
export function rateLimitMailbox(email: string): string {
	const at = email.lastIndexOf("@");
	let local = email.slice(0, at).toLowerCase();
	let domain = email.slice(at + 1).toLowerCase();
	local = local.split("+")[0];
	if (domain === "googlemail.com") domain = "gmail.com";
	if (domain === "gmail.com") local = local.replace(/\./g, "");
	return `${local}@${domain}`;
}

function ipv6Groups(ip: string): string[] {
	const lower = ip.toLowerCase();
	const [head, tail = ""] = lower.split("::");
	const left = head ? head.split(":") : [];
	const right = lower.includes("::") && tail ? tail.split(":") : [];
	const missing = 8 - left.length - right.length;
	const groups = lower.includes("::") ? [...left, ...Array(Math.max(missing, 0)).fill("0"), ...right] : left;
	return groups.map((group) => group.replace(/^0+(?=.)/, ""));
}

/** One client address for rate limiting (IPv6 written canonically, so spellings can't differ). */
export function rateLimitAddress(ip: string): string {
	return ip.includes(":") ? ipv6Groups(ip).join(":") : ip;
}

/** The client network for rate limiting: an IPv4 /24 or an IPv6 /64. */
export function rateLimitNetwork(ip: string): string {
	if (!ip.includes(":")) return `${ip.split(".").slice(0, 3).join(".")}.0/24`;
	return `${ipv6Groups(ip).slice(0, 4).join(":")}::/64`;
}
