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

/** Creates a session for the user, sets the cookie and returns the token hash. */
export async function startSession(
	c: Context<AppEnv>, db: D1Database, user: Pick<SessionUser, "id" | "email" | "display_name">,
): Promise<string> {
	const userId = user.id;
	const token = generateToken();
	const tokenHash = await hashToken(token);
	const now = Date.now();
	const userAgent = (c.req.header("User-Agent") ?? "").slice(0, 200) || null;
	await db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
		VALUES (?, ?, ?, ?, ?, ?)`).bind(tokenHash, userId, now, now + SESSION_TTL_MS, now, userAgent).run();
	setSessionCookie(c, token);
	c.set("session", Promise.resolve({ id: user.id, email: user.email, display_name: user.display_name, session_hash: tokenHash }));
	return tokenHash;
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
