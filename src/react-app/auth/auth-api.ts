/** Client calls for /api/auth (see src/worker/routes/auth.ts). The session is an HttpOnly cookie. */
import { requestJson } from "../lib/api";
import { getBrowserId } from "../lib/storage";

export interface AuthUser {
	id: string;
	email: string;
	displayName: string | null;
}

export interface AccountParty {
	id: string;
	name: string;
	eventDate: string | null;
	startTime: string | null;
	role: "organiser" | "guest";
	memberName: string | null;
}

export interface MeResponse {
	user: AuthUser | null;
	parties: AccountParty[];
}

function jsonInit(method: string, json?: unknown): RequestInit {
	const headers: Record<string, string> = { "X-Browser-Id": getBrowserId() };
	if (json !== undefined) headers["Content-Type"] = "application/json";
	return { method, headers, credentials: "same-origin", ...(json !== undefined ? { body: JSON.stringify(json) } : {}) };
}

export function fetchMe(): Promise<MeResponse> {
	return requestJson<MeResponse>("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
}

export interface MagicLinkRequest {
	email: string;
	/** A same-site path to come back to after signing in. */
	returnTo?: string;
	/** With memberId: attach the email to this browser's membership of that party. */
	partyId?: string;
	memberId?: string;
}

export function requestMagicLink(body: MagicLinkRequest): Promise<{ ok: true; message: string }> {
	return requestJson("/api/auth/magic-link", jsonInit("POST", body));
}

export interface VerifyPreview {
	/** Masked address, e.g. "m•••@example.com". */
	email: string;
	/** Present when confirming may also link the person's place in a party (same browser that asked). */
	membership: { partyName: string; memberName: string } | null;
}

/** Read-only: what signing in with this link would do. Never uses the link up. */
export function previewMagicLink(token: string): Promise<VerifyPreview> {
	return requestJson("/api/auth/verify/preview", jsonInit("POST", { token }));
}

export function verifyMagicLink(token: string, linkMembership: boolean): Promise<{ user: AuthUser; returnTo: string | null; linked: boolean }> {
	return requestJson("/api/auth/verify", jsonInit("POST", { token, linkMembership }));
}

/** Signed in: make this browser's existing place in the party belong to the account. */
export function linkMembershipToAccount(partyId: string): Promise<{ member: { id: string; name: string; hasAccount: boolean } }> {
	return requestJson(`/api/parties/${encodeURIComponent(partyId)}/members/me/link-account`, jsonInit("POST"));
}

export function updateProfile(displayName: string | null): Promise<{ user: AuthUser }> {
	return requestJson("/api/auth/me", jsonInit("PATCH", { displayName }));
}

export function signOutRequest(everywhere = false): Promise<{ ok: true }> {
	return requestJson(everywhere ? "/api/auth/sign-out-everywhere" : "/api/auth/sign-out", jsonInit("POST"));
}

export function deleteAccountRequest(): Promise<{ ok: true }> {
	return requestJson("/api/auth/me", jsonInit("DELETE"));
}

/** `/sign-in?returnTo=…` for the current page (or a given path). */
export function signInHref(returnTo = window.location.pathname + window.location.search): string {
	return `/sign-in?returnTo=${encodeURIComponent(returnTo)}`;
}

/** Only same-site paths (mirrors the server's check) — never an absolute or protocol-relative URL. */
export function safeReturnPath(value: string | null | undefined, fallback = "/account"): string {
	// eslint-disable-next-line no-control-regex
	if (!value || !value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) return fallback;
	try {
		const url = new URL(value, window.location.origin);
		return url.origin === window.location.origin ? `${url.pathname}${url.search}${url.hash}` : fallback;
	} catch {
		return fallback;
	}
}
