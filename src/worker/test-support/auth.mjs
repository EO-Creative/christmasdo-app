/**
 * Auth helpers for Worker tests.
 *
 *   const EMAIL = fakeEmail();                      // captures messages instead of sending
 *   const cookie = await signIn(DB);                // "__Host-cd_session=…" via the real magic-link flow
 *   await app.request(path, { headers: { Cookie: cookie } }, { DB });
 *   ...credentialHeaders(adminToken)                // Cookie for a session, X-Party-Admin for a legacy token
 *   const token = await makeLegacyParty(DB, partyId) // turn a party into an unclaimed legacy party
 */
import app from "../index.ts";
import { hashToken } from "../lib/party-auth.ts";

export const SESSION_COOKIE = "__Host-cd_session";

/** A fake Cloudflare Email Service binding. `sent` holds every message; `fail` makes the next sends throw. */
export function fakeEmail() {
	const binding = {
		sent: [],
		/** Set to an error code (e.g. "E_RATE_LIMIT_EXCEEDED") to make send() throw like the real binding. */
		failWith: undefined,
		async send(message) {
			if (!message || typeof message !== "object") throw new TypeError("send() needs a message");
			if (!message.from?.email || !message.from?.name) throw new TypeError("from needs email and name");
			if (binding.failWith) throw Object.assign(new Error(`send failed: ${binding.failWith}`), { code: binding.failWith });
			binding.sent.push(message);
			return { messageId: `test-${binding.sent.length}` };
		},
		/** The sign-in token from the most recent message (optionally to `to`). */
		lastToken(to) {
			const message = [...binding.sent].reverse().find((item) => to === undefined || item.to === to);
			const match = message && /token=([\w-]{43})/.exec(message.text);
			return match?.[1];
		},
	};
	return binding;
}

let counter = 0;

/** A unique test email address. */
export function testEmail(prefix = "organiser") {
	counter += 1;
	return `${prefix}-${counter}@example.com`;
}

export const LOGIN_COOKIE = "__Host-cd_login";

/** The `name=value` pair of cookie `name` from a response's Set-Cookie headers (or undefined). */
export function cookiePairFrom(response, name) {
	const header = response.headers.get("Set-Cookie") ?? "";
	const match = new RegExp(`${name}=([^;]*)`).exec(header);
	return match && match[1] ? `${name}=${match[1]}` : undefined;
}

/** The session cookie pair from a response (or undefined). */
export function sessionCookieFrom(response) {
	return cookiePairFrom(response, SESSION_COOKIE);
}

/**
 * Signs in through the real flow (POST /magic-link → token from the fake email → POST /verify) and
 * returns the session cookie pair. `headers` go on both requests (e.g. X-Browser-Id).
 */
export async function signIn(DB, email = testEmail(), { headers = {}, body = {} } = {}) {
	const EMAIL = fakeEmail();
	const requested = await app.request("/api/auth/magic-link", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ email, ...body }),
	}, { DB, EMAIL });
	if (requested.status !== 202) throw new Error(`magic-link failed: ${requested.status} ${await requested.text()}`);
	const verified = await app.request("/api/auth/verify", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ token: EMAIL.lastToken() }),
	}, { DB });
	if (verified.status !== 200) throw new Error(`verify failed: ${verified.status} ${await verified.text()}`);
	return sessionCookieFrom(verified);
}

/** Like {@link signIn}, returning headers ready to spread into a request. */
export async function signedInHeaders(DB, email) {
	return { Cookie: await signIn(DB, email) };
}

/** Headers for an organiser credential: a session cookie pair, or a legacy admin token. */
export function credentialHeaders(credential) {
	if (!credential) return {};
	return credential.startsWith(`${SESSION_COOKIE}=`) ? { Cookie: credential } : { "X-Party-Admin": credential };
}

/**
 * The request helper shared by the party test files:
 *   const { status, data, text, headers } = await callApi(DB, "POST", path, { body, browserId, adminToken, headers });
 * `adminToken` is the organiser credential: a session cookie pair or a legacy X-Party-Admin token.
 * Creating a party requires a signed-in organiser, so `POST /api/parties` without a credential signs
 * in a fresh organiser first and returns that session as `data.adminToken`; tests pass it back as
 * `adminToken` exactly like the legacy token. `data` is parsed only for JSON responses.
 */
export async function callApi(DB, method, path, { body, browserId, adminToken, headers = {} } = {}) {
	let credential = adminToken;
	const creatingParty = method === "POST" && path === "/api/parties";
	if (creatingParty && credential === undefined && !("Cookie" in headers)) credential = await signIn(DB);
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(browserId ? { "X-Browser-Id": browserId } : {}),
			...credentialHeaders(credential),
			...headers,
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
	}, { DB });
	const text = await response.text();
	const isJson = (response.headers.get("content-type") ?? "").includes("json");
	const data = isJson && text ? JSON.parse(text) : undefined;
	if (creatingParty && response.status === 201 && data && credential) data.adminToken = credential;
	return { status: response.status, headers: response.headers, text, data };
}

/**
 * Turns a party into a legacy party (as created before accounts): no organiser account and a known
 * admin token, which is returned.
 */
export async function makeLegacyParty(DB, partyId, token = "L".repeat(43)) {
	DB.sqlite.prepare("UPDATE parties SET organiser_user_id = NULL, admin_token_hash = ? WHERE id = ?").run(await hashToken(token), partyId);
	DB.sqlite.prepare("UPDATE party_members SET user_id = NULL WHERE party_id = ?").run(partyId);
	return token;
}
