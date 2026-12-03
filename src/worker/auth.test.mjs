import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { SESSION_REFRESH_MS } from "./lib/auth.ts";
import { MAGIC_LINK_SENT_MESSAGE, MAX_LINKS_PER_EMAIL, MAX_LINKS_PER_IP } from "./routes/auth.ts";
import {
	SESSION_COOKIE, callApi as call, fakeEmail, makeLegacyParty, sessionCookieFrom, signIn,
} from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const guestBrowser = "22222222-2222-4222-8222-222222222222";
const phoneBrowser = "33333333-3333-4333-8333-333333333333";
const tabletBrowser = "55555555-5555-4555-8555-555555555555";
const strangerBrowser = "66666666-6666-4666-8666-666666666666";

/** POST /api/auth/magic-link with a fake mail binding. `url` lets a test pick the request origin. */
async function requestLink(DB, EMAIL, body, { headers = {}, url = "http://localhost/api/auth/magic-link" } = {}) {
	const response = await app.request(url, {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify(body),
	}, { DB, EMAIL });
	const text = await response.text();
	return { status: response.status, text, data: text ? JSON.parse(text) : undefined, headers: response.headers };
}

async function verify(DB, token, headers = {}) {
	const response = await app.request("/api/auth/verify", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...headers },
		body: JSON.stringify({ token }),
	}, { DB });
	const text = await response.text();
	return { status: response.status, text, data: text ? JSON.parse(text) : undefined, headers: response.headers };
}

async function me(DB, cookie) {
	return call(DB, "GET", "/api/auth/me", { headers: cookie ? { Cookie: cookie } : {} });
}

/** A party run by a signed-in organiser, plus a guest who joined from their own browser. */
async function partyWithGuest(DB = createTestD1()) {
	const organiser = await signIn(DB, "olivia@example.com");
	const created = await call(DB, "POST", "/api/parties", {
		adminToken: organiser, browserId: organiserBrowser, body: { name: "Acme Do", organiserName: "Olivia" },
	});
	assert.equal(created.status, 201, created.text);
	const joined = await call(DB, "POST", `/api/parties/${created.data.party.id}/members`, { browserId: guestBrowser, body: { name: "Gus" } });
	assert.equal(joined.status, 201, joined.text);
	return { DB, organiser, party: created.data.party, olivia: created.data.member, gus: joined.data.member };
}

test("the auth tables exist with their constraints", () => {
	const DB = createTestD1();
	const tables = DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
	for (const table of ["users", "magic_links", "sessions", "auth_rate_limits"]) assert.ok(tables.includes(table), table);
	assert.throws(() => DB.sqlite.prepare("INSERT INTO users (id, email, created_at) VALUES ('u', 'Upper@Example.com', 1)").run(), /CHECK/);
	DB.sqlite.prepare("INSERT INTO users (id, email, created_at) VALUES ('u', 'a@example.com', 1)").run();
	assert.throws(() => DB.sqlite.prepare("INSERT INTO users (id, email, created_at) VALUES ('v', 'a@example.com', 1)").run(), /UNIQUE/);
	assert.throws(() => DB.sqlite.prepare(`INSERT INTO magic_links (token_hash, email, return_to, created_at, expires_at)
		VALUES ('h', 'a@example.com', 'https://evil.example', 1, 2)`).run(), /CHECK/);
});

test("requesting a link never reveals whether an account exists and sends a festive, expiring email", async () => {
	const DB = createTestD1();
	await signIn(DB, "existing@example.com");
	const EMAIL = fakeEmail();
	const existing = await requestLink(DB, EMAIL, { email: "  Existing@Example.com " });
	const fresh = await requestLink(DB, EMAIL, { email: "new-person@example.com" });
	assert.equal(existing.status, 202);
	assert.equal(fresh.status, 202);
	assert.deepEqual(existing.data, fresh.data);
	assert.deepEqual(fresh.data, { ok: true, message: MAGIC_LINK_SENT_MESSAGE });
	assert.equal(existing.headers.get("Cache-Control"), "no-store");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1, "requesting a link creates no account");

	assert.equal(EMAIL.sent.length, 2);
	const [message] = EMAIL.sent;
	assert.equal(message.to, "existing@example.com", "addresses are normalised");
	assert.deepEqual(message.from, { email: "hello@christmasdo.app", name: "Christmas Do" });
	assert.equal(message.subject, "Your Christmas Do sign-in link");
	for (const body of [message.text, message.html]) {
		assert.match(body, /15 minutes/);
		assert.match(body, /If you didn(?:'|&#39;)t ask for this, you can ignore it/);
		assert.match(body, /http:\/\/localhost\/auth\/verify\?token=[\w-]{43}/, "localhost keeps its own origin");
	}
	// Only the hash is stored.
	const token = EMAIL.lastToken("existing@example.com");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM magic_links WHERE token_hash = ?").get(token).n, 0);

	// Production and unknown hosts always link to https://christmasdo.app (a spoofed Host can't redirect the link).
	await requestLink(DB, EMAIL, { email: "a@example.com" }, { url: "https://christmasdo.app/api/auth/magic-link" });
	assert.match(EMAIL.sent.at(-1).text, /https:\/\/christmasdo\.app\/auth\/verify\?token=/);
	await requestLink(DB, EMAIL, { email: "b@example.com" }, { url: "https://evil.example/api/auth/magic-link" });
	assert.match(EMAIL.sent.at(-1).text, /https:\/\/christmasdo\.app\/auth\/verify\?token=/);
});

test("emails, unknown fields and return paths are validated; only same-site paths are accepted", async () => {
	const DB = createTestD1();
	const EMAIL = fakeEmail();
	for (const email of [undefined, "", "nope", "a@b", "a b@example.com", "<a@example.com>", `${"x".repeat(250)}@example.com`, 42]) {
		const response = await requestLink(DB, EMAIL, { email });
		assert.equal(response.status, 400, `expected 400 for ${email}`);
	}
	assert.equal((await requestLink(DB, EMAIL, { email: "a@example.com", extra: 1 })).status, 400);
	for (const returnTo of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "p/123", "/ok\nx", 42, "/" + "x".repeat(600)]) {
		const response = await requestLink(DB, EMAIL, { email: "a@example.com", returnTo });
		assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(returnTo)}`);
	}
	assert.equal(EMAIL.sent.length, 0);

	const ok = await requestLink(DB, EMAIL, { email: "a@example.com", returnTo: "/?resume=create" });
	assert.equal(ok.status, 202);
	const verified = await verify(DB, EMAIL.lastToken());
	assert.equal(verified.data.returnTo, "/?resume=create");
});

test("links are rate limited per email and per client IP, storing only hashes", async () => {
	const DB = createTestD1();
	const EMAIL = fakeEmail();
	for (let index = 0; index < MAX_LINKS_PER_EMAIL; index++) {
		assert.equal((await requestLink(DB, EMAIL, { email: "busy@example.com" })).status, 202);
	}
	const limited = await requestLink(DB, EMAIL, { email: "Busy@example.com" });
	assert.equal(limited.status, 429);
	assert.match(limited.data.error, /wait/);
	assert.equal(EMAIL.sent.length, MAX_LINKS_PER_EMAIL);
	assert.equal((await requestLink(DB, EMAIL, { email: "other@example.com" })).status, 202, "other addresses are unaffected");

	const ip = { "CF-Connecting-IP": "203.0.113.9" };
	for (let index = 0; index < MAX_LINKS_PER_IP; index++) {
		assert.equal((await requestLink(DB, EMAIL, { email: `person-${index}@example.com` }, { headers: ip })).status, 202);
	}
	assert.equal((await requestLink(DB, EMAIL, { email: "one-more@example.com" }, { headers: ip })).status, 429);
	assert.equal((await requestLink(DB, EMAIL, { email: "one-more@example.com" }, { headers: { "CF-Connecting-IP": "198.51.100.1" } })).status, 202);

	const keys = DB.sqlite.prepare("SELECT key FROM auth_rate_limits").all().map((row) => row.key);
	assert.ok(keys.every((key) => /^(email|ip):[\da-f]{64}$/.test(key)), "no raw emails or IPs");
	assert.ok(!JSON.stringify(keys).includes("203.0.113.9"));

	// Old windows are purged opportunistically.
	DB.sqlite.prepare("INSERT INTO auth_rate_limits (key, window_start, count) VALUES ('ip:old', 0, 3)").run();
	await requestLink(DB, EMAIL, { email: "purge@example.com" });
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM auth_rate_limits WHERE key = 'ip:old'").get().n, 0);
});

test("mail transport failures are a friendly 503; refused recipients look like success", async () => {
	const DB = createTestD1();
	const errors = [];
	const originalError = console.error;
	console.error = (...args) => errors.push(args.join(" "));
	try {
		const EMAIL = fakeEmail();
		EMAIL.failWith = "E_RECIPIENT_SUPPRESSED";
		assert.equal((await requestLink(DB, EMAIL, { email: "suppressed@example.com" })).status, 202);
		EMAIL.failWith = "E_DAILY_LIMIT_EXCEEDED";
		const down = await requestLink(DB, EMAIL, { email: "someone@example.com" });
		assert.equal(down.status, 503);
		assert.match(down.data.error, /couldn’t send/);
		const unconfigured = await requestLink(DB, undefined, { email: "someone@example.com" });
		assert.equal(unconfigured.status, 503);
	} finally {
		console.error = originalError;
	}
	assert.ok(errors.some((line) => line.includes("E_DAILY_LIMIT_EXCEEDED")));
	assert.ok(errors.every((line) => !line.includes("@")), "logs never contain addresses");
});

test("verifying is single use, expires, survives a concurrent double click and creates the account", async () => {
	const DB = createTestD1();
	const EMAIL = fakeEmail();
	await requestLink(DB, EMAIL, { email: "New.Person@Example.com" });
	const token = EMAIL.lastToken();

	const [first, second] = await Promise.all([verify(DB, token), verify(DB, token)]);
	assert.deepEqual([first.status, second.status].sort(), [200, 400], "exactly one wins");
	const winner = first.status === 200 ? first : second;
	assert.equal(winner.data.user.email, "new.person@example.com");
	assert.equal(winner.data.user.displayName, null);
	assert.equal(winner.data.returnTo, null);
	assert.equal(winner.headers.get("Cache-Control"), "no-store");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM users").get().n, 1);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 1);
	const again = await verify(DB, token);
	assert.equal(again.status, 400);
	assert.match(again.data.error, /expired or has already been used/);

	await requestLink(DB, EMAIL, { email: "late@example.com" });
	DB.sqlite.prepare("UPDATE magic_links SET expires_at = ? WHERE used_at IS NULL").run(Date.now() - 1);
	assert.equal((await verify(DB, EMAIL.lastToken())).status, 400, "expired");
	assert.equal((await verify(DB, "nope")).status, 400);
	assert.equal((await verify(DB, "x".repeat(43))).status, 400);

	// Signing in again reuses the account and records the login.
	await requestLink(DB, EMAIL, { email: "new.person@example.com" });
	const repeat = await verify(DB, EMAIL.lastToken());
	assert.equal(repeat.data.user.id, winner.data.user.id);
	assert.ok(DB.sqlite.prepare("SELECT last_login_at FROM users").get().last_login_at > 0);
});

test("sessions use a locked-down cookie, slide at most daily, and expired sessions are ignored", async () => {
	const DB = createTestD1();
	const EMAIL = fakeEmail();
	await requestLink(DB, EMAIL, { email: "cookie@example.com" });
	const verified = await verify(DB, EMAIL.lastToken(), { "User-Agent": "TestBrowser/1.0" });
	const setCookie = verified.headers.get("Set-Cookie");
	assert.match(setCookie, new RegExp(`^${SESSION_COOKIE}=[\\w-]{43};`));
	for (const flag of ["Max-Age=2592000", "Path=/", "Secure", "HttpOnly", "SameSite=Lax"]) assert.ok(setCookie.includes(flag), flag);
	assert.ok(!/Domain=/i.test(setCookie), "__Host- cookies have no Domain");
	const cookie = sessionCookieFrom(verified);
	const row = DB.sqlite.prepare("SELECT * FROM sessions").get();
	assert.notEqual(row.token_hash, cookie.split("=")[1], "only the hash is stored");
	assert.equal(row.user_agent, "TestBrowser/1.0");

	const current = await me(DB, cookie);
	assert.equal(current.data.user.email, "cookie@example.com");
	assert.equal(current.headers.get("Cache-Control"), "no-store");
	assert.equal(current.headers.get("Set-Cookie"), null, "a fresh session is not re-issued");

	// Last used over a day ago: extended and the cookie re-issued.
	const old = Date.now() - SESSION_REFRESH_MS - 1000;
	DB.sqlite.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ?").run(old, Date.now() + 1000);
	const slid = await me(DB, cookie);
	assert.ok(slid.headers.get("Set-Cookie")?.includes("Max-Age=2592000"));
	assert.ok(DB.sqlite.prepare("SELECT expires_at FROM sessions").get().expires_at > Date.now() + 29 * 24 * 3600 * 1000);

	DB.sqlite.prepare("UPDATE sessions SET expires_at = ?").run(Date.now() - 1);
	assert.equal((await me(DB, cookie)).data.user, null, "expired sessions are ignored");
	assert.equal((await me(DB, `${SESSION_COOKIE}=garbage`)).data.user, null);
	assert.deepEqual((await me(DB)).data, { user: null, parties: [] });
});

test("signing out ends this session; signing out everywhere ends them all", async () => {
	const DB = createTestD1();
	const laptop = await signIn(DB, "two@example.com");
	const phone = await signIn(DB, "two@example.com");
	const signedOut = await call(DB, "POST", "/api/auth/sign-out", { headers: { Cookie: laptop } });
	assert.equal(signedOut.status, 200);
	assert.match(signedOut.headers.get("Set-Cookie"), /Max-Age=0/);
	assert.equal((await me(DB, laptop)).data.user, null);
	assert.equal((await me(DB, phone)).data.user.email, "two@example.com");

	const tablet = await signIn(DB, "two@example.com");
	assert.equal((await call(DB, "POST", "/api/auth/sign-out-everywhere", {})).status, 401);
	assert.equal((await call(DB, "POST", "/api/auth/sign-out-everywhere", { headers: { Cookie: phone } })).status, 200);
	assert.equal((await me(DB, phone)).data.user, null);
	assert.equal((await me(DB, tablet)).data.user, null);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 0);
});

test("CSRF: state-changing API requests from another origin are refused", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB);
	const post = (origin, url = "http://localhost/api/auth/sign-out") => app.request(url, {
		method: "POST", headers: { Cookie: cookie, ...(origin ? { Origin: origin } : {}) },
	}, { DB });
	const evil = await post("https://evil.example");
	assert.equal(evil.status, 403);
	assert.match((await evil.json()).error, /another website/);
	assert.equal((await me(DB, cookie)).data.user !== null, true, "the session survived");
	assert.equal((await call(DB, "POST", "/api/parties", { headers: { Cookie: cookie, Origin: "null" }, browserId: organiserBrowser, body: { name: "X", organiserName: "Y" } })).status, 403);
	assert.equal((await post("https://christmasdo.app")).status, 200, "the production origin is allowed");
	const sameOrigin = await app.request("http://localhost:5173/api/auth/sign-out", { method: "POST", headers: { Origin: "http://localhost:5173" } }, { DB });
	assert.equal(sameOrigin.status, 200);
	const read = await app.request("/api/auth/me", { headers: { Origin: "https://evil.example" } }, { DB });
	assert.equal(read.status, 200, "reads are not affected");
});

test("an invitee adds an email to their membership and is recognised on every signed-in device", async () => {
	const { DB, party, gus, olivia } = await partyWithGuest();
	const EMAIL = fakeEmail();
	const partyPath = `/api/parties/${party.id}`;

	// Only your own membership, and only with its party.
	assert.equal((await requestLink(DB, EMAIL, { email: "gus@example.com", partyId: party.id, memberId: olivia.id }, { headers: { "X-Browser-Id": guestBrowser } })).status, 403);
	assert.equal((await requestLink(DB, EMAIL, { email: "gus@example.com", partyId: party.id, memberId: gus.id }, { headers: { "X-Browser-Id": strangerBrowser } })).status, 403);
	assert.equal((await requestLink(DB, EMAIL, { email: "gus@example.com", memberId: gus.id }, { headers: { "X-Browser-Id": guestBrowser } })).status, 400);
	assert.equal((await requestLink(DB, EMAIL, { email: "gus@example.com", partyId: "00000000-0000-4000-8000-000000000000" })).status, 404);
	assert.equal(EMAIL.sent.length, 0);

	const requested = await requestLink(DB, EMAIL, { email: "gus@example.com", partyId: party.id, memberId: gus.id, returnTo: `/p/${party.id}` },
		{ headers: { "X-Browser-Id": guestBrowser } });
	assert.equal(requested.status, 202);
	assert.match(EMAIL.sent[0].text, /“Acme Do”/, "the email names the party");
	assert.match(EMAIL.sent[0].html, /Acme Do/);

	// Opened on a phone that never visited the party: the membership is linked and the phone attached.
	const verified = await verify(DB, EMAIL.lastToken(), { "X-Browser-Id": phoneBrowser });
	assert.equal(verified.status, 200, verified.text);
	assert.equal(verified.data.returnTo, `/p/${party.id}`);
	const gusCookie = sessionCookieFrom(verified);
	const userId = verified.data.user.id;
	assert.equal(DB.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(gus.id).user_id, userId);
	assert.equal((await call(DB, "GET", partyPath, { browserId: phoneBrowser })).data.me.id, gus.id, "the phone is a device of Gus");

	// A third browser, signed in, is Gus straight away; the guest list shows only hasAccount, never the email.
	const tablet = await call(DB, "GET", partyPath, { browserId: tabletBrowser, headers: { Cookie: gusCookie } });
	assert.deepEqual(tablet.data.me, { id: gus.id, name: "Gus", hasAccount: true });
	assert.equal(tablet.data.members.find((member) => member.id === gus.id).hasAccount, true);
	assert.equal(tablet.data.members.find((member) => member.id === gus.id).onApp, true);
	const guests = await call(DB, "GET", `${partyPath}/guests`, { browserId: tabletBrowser, headers: { Cookie: gusCookie } });
	assert.equal(guests.status, 200);
	for (const response of [tablet, guests, await call(DB, "GET", partyPath)]) {
		assert.ok(!response.text.includes("@example.com"), "emails never appear in party or guest responses");
		assert.ok(!response.text.includes(userId), "user ids are not exposed either");
	}
	const rsvp = await call(DB, "PUT", `${partyPath}/guests/me`, { browserId: tabletBrowser, headers: { Cookie: gusCookie }, body: { rsvp: "yes" } });
	assert.equal(rsvp.status, 200, rsvp.text);
	assert.equal(DB.sqlite.prepare("SELECT rsvp FROM party_members WHERE id = ?").get(gus.id).rsvp, "yes");

	// /me lists the party as joined.
	const account = await me(DB, gusCookie);
	assert.deepEqual(account.data.parties.map(({ id, role, memberName }) => ({ id, role, memberName })),
		[{ id: party.id, role: "guest", memberName: "Gus" }]);

	// The organiser can't edit another account's membership through a sign-in link either.
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM party_members WHERE party_id = ?").get(party.id).n, 2, "no duplicates");
});

test("an account that already has a membership keeps it; the verifying browser joins it as a device", async () => {
	const { DB, party, gus } = await partyWithGuest();
	// Gus's account joined from the tablet first.
	const gusCookie = await signIn(DB, "gus@example.com");
	const tabletJoin = await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId: tabletBrowser, headers: { Cookie: gusCookie }, body: { name: "Gus T" } });
	assert.equal(tabletJoin.status, 201);
	// The laptop membership (gus) then asks for a link to the same email; merging is out of scope.
	const EMAIL = fakeEmail();
	await requestLink(DB, EMAIL, { email: "gus@example.com", partyId: party.id, memberId: gus.id }, { headers: { "X-Browser-Id": guestBrowser } });
	const verified = await verify(DB, EMAIL.lastToken(), { "X-Browser-Id": phoneBrowser });
	assert.equal(verified.status, 200);
	assert.equal(DB.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(gus.id).user_id, null, "not merged");
	assert.equal((await call(DB, "GET", `/api/parties/${party.id}`, { browserId: phoneBrowser })).data.me.id, tabletJoin.data.member.id);
});

test("signed-in joins link the account; a browser's existing membership is linked rather than duplicated", async () => {
	const { DB, party, gus } = await partyWithGuest();
	const path = `/api/parties/${party.id}/members`;
	const cookie = await signIn(DB, "gus@example.com");
	// Recognised by browser only: not linked silently.
	const viewed = await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser, headers: { Cookie: cookie } });
	assert.deepEqual(viewed.data.me, { id: gus.id, name: "Gus", hasAccount: false });
	assert.equal(DB.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(gus.id).user_id, null);
	// Joining (re-saving the name) while signed in links it.
	const joined = await call(DB, "POST", path, { browserId: guestBrowser, headers: { Cookie: cookie }, body: { name: "Gus" } });
	assert.equal(joined.status, 200);
	assert.equal(joined.data.member.id, gus.id);
	assert.ok(DB.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(gus.id).user_id);
	assert.equal((await call(DB, "GET", `/api/parties/${party.id}`, { browserId: tabletBrowser, headers: { Cookie: cookie } })).data.me.id, gus.id);

	// Someone else signed in on Gus's browser is not Gus, and joining doesn't touch Gus's row.
	const sam = await signIn(DB, "sam@example.com");
	assert.equal((await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser, headers: { Cookie: sam } })).data.me, null);
	const samJoined = await call(DB, "POST", path, { browserId: guestBrowser, headers: { Cookie: sam }, body: { name: "Sam" } });
	assert.equal(samJoined.status, 201, samJoined.text);
	assert.notEqual(samJoined.data.member.id, gus.id);
	assert.equal(DB.sqlite.prepare("SELECT name FROM party_members WHERE id = ?").get(gus.id).name, "Gus");
	assert.equal(DB.sqlite.prepare("SELECT browser_id FROM party_members WHERE id = ?").get(samJoined.data.member.id).browser_id, null);
	// Signed out, the browser is still Gus's (legacy browser identity).
	assert.equal((await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser })).data.me.id, gus.id);
});

test("the organiser is recognised by their account; other accounts and old tokens are not organisers", async () => {
	const { DB, party, organiser, olivia } = await partyWithGuest();
	const path = `/api/parties/${party.id}`;
	const onPhone = await call(DB, "GET", path, { browserId: phoneBrowser, headers: { Cookie: organiser } });
	assert.equal(onPhone.data.isAdmin, true);
	assert.equal(onPhone.data.organiserSecured, true);
	assert.equal(onPhone.data.me.id, olivia.id, "the organiser is their member on a new device");
	assert.equal((await call(DB, "PATCH", path, { headers: { Cookie: organiser }, body: { notes: "From the phone" } })).status, 200);

	const other = await signIn(DB, "mallory@example.com");
	assert.equal((await call(DB, "GET", path, { headers: { Cookie: other } })).data.isAdmin, false);
	const denied = await call(DB, "PATCH", path, { headers: { Cookie: other }, body: { name: "Hacked" } });
	assert.equal(denied.status, 403);
	assert.match(denied.data.error, /organiser’s account/);
	// No token can match the random hash stored for account-run parties.
	assert.equal((await call(DB, "PATCH", path, { adminToken: "A".repeat(43), body: { name: "Hacked" } })).status, 403);
});

test("legacy parties keep their token until the organiser claims them, which rotates it", async () => {
	const { DB, party, olivia } = await partyWithGuest();
	const path = `/api/parties/${party.id}`;
	const legacyToken = await makeLegacyParty(DB, party.id);
	const legacy = await call(DB, "GET", path, { browserId: organiserBrowser, adminToken: legacyToken });
	assert.equal(legacy.data.isAdmin, true);
	assert.equal(legacy.data.organiserSecured, false);

	const claim = `${path}/claim-organiser`;
	assert.equal((await call(DB, "POST", claim, { browserId: organiserBrowser, adminToken: legacyToken })).status, 401, "needs an account");
	const olivias = await signIn(DB, "olivia.new@example.com");
	const noToken = await call(DB, "POST", claim, { browserId: organiserBrowser, headers: { Cookie: olivias } });
	assert.equal(noToken.status, 403);
	const claimed = await call(DB, "POST", claim, { browserId: organiserBrowser, headers: { Cookie: olivias, "X-Party-Admin": legacyToken } });
	assert.equal(claimed.status, 200, claimed.text);
	assert.equal(claimed.data.organiserSecured, true);
	assert.equal((await call(DB, "POST", claim, { headers: { Cookie: olivias } })).status, 200, "idempotent for the organiser");

	const row = DB.sqlite.prepare("SELECT organiser_user_id FROM parties WHERE id = ?").get(party.id);
	assert.ok(row.organiser_user_id);
	assert.ok(DB.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(olivia.id).user_id, "the organiser's member is linked");
	// The old organiser link stops working; the account works everywhere.
	assert.equal((await call(DB, "GET", path, { adminToken: legacyToken })).data.isAdmin, false);
	assert.equal((await call(DB, "PATCH", path, { adminToken: legacyToken, body: { name: "Old link" } })).status, 403);
	assert.equal((await call(DB, "GET", path, { browserId: tabletBrowser, headers: { Cookie: olivias } })).data.isAdmin, true);
	// Nobody else can claim it now.
	const mallory = await signIn(DB, "mallory@example.com");
	assert.equal((await call(DB, "POST", claim, { headers: { Cookie: mallory, "X-Party-Admin": legacyToken } })).status, 409);
});

test("the organiser deletes a party and every feature's data goes with it", async () => {
	const DB = createTestD1();
	const { party, organiser, gus } = await partyWithGuest(DB);
	const base = `/api/parties/${party.id}`;
	const asOrganiser = { browserId: organiserBrowser, adminToken: organiser };
	const people = [{ browserId: organiserBrowser }, { browserId: guestBrowser }];
	for (const [index, name] of ["Priya", "Sam"].entries()) {
		const browserId = `7777777${index}-7777-4777-8777-777777777777`;
		assert.equal((await call(DB, "POST", `${base}/members`, { browserId, body: { name } })).status, 201);
		people.push({ browserId });
	}
	const check = (response) => assert.ok(response.status < 300, response.text);
	check(await call(DB, "POST", `${base}/guests`, { ...asOrganiser, body: { name: "Offline Owen" } }));
	check(await call(DB, "POST", `${base}/dates/options`, { ...asOrganiser, body: { date: "2026-12-18" } }));
	const options = (await call(DB, "GET", `${base}/dates`, { browserId: guestBrowser })).data.options;
	check(await call(DB, "PUT", `${base}/dates/answers`, { browserId: guestBrowser, body: { answers: { [options[0].id]: "yes" } } }));
	for (const person of people) check(await call(DB, "POST", `${base}/santa/participants`, { browserId: person.browserId }));
	check(await call(DB, "POST", `${base}/santa/draw`, asOrganiser));
	check(await call(DB, "POST", `${base}/budget/expenses`, { browserId: guestBrowser, body: {
		description: "Deposit", amountPence: 1000, category: "deposit", paidByMemberId: gus.id, splitMode: "equal", memberIds: [gus.id],
	} }));
	check(await call(DB, "POST", `${base}/itinerary`, { ...asOrganiser, body: { startTime: "19:00", title: "Dinner", kind: "food" } }));
	check(await call(DB, "POST", `${base}/awards/categories`, { ...asOrganiser, body: { title: "Best jumper" } }));
	check(await call(DB, "POST", "/api/searches", { browserId: organiserBrowser, body: {
		location: { label: "York, UK", lat: 53.96, lon: -1.08 }, groupSize: 10, radiusKm: 5, types: ["food"], partyId: party.id,
		results: { activities: [], food: [{ id: "r-1", type: "node", lat: 53.96, lon: -1.08, category: "restaurant", distance: 100, tags: { name: "R" } }], drinks: [] },
	} }));

	assert.equal((await call(DB, "DELETE", base, { browserId: guestBrowser })).status, 403, "members can't delete the party");
	const other = await signIn(DB, "mallory@example.com");
	assert.equal((await call(DB, "DELETE", base, { headers: { Cookie: other } })).status, 403);
	const deleted = await call(DB, "DELETE", base, asOrganiser);
	assert.equal(deleted.status, 200, deleted.text);
	assert.equal((await call(DB, "GET", base)).status, 404);

	const keep = new Set(["users", "sessions", "magic_links", "auth_rate_limits", "venue_cache", "ai_daily_usage", "d1_migrations"]);
	const tables = DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()
		.map((row) => row.name).filter((name) => !keep.has(name));
	assert.ok(tables.length >= 15, tables.join());
	for (const table of tables) assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} is empty`);
	assert.equal((await me(DB, organiser)).data.parties.length, 0);
});

test("accounts: /me lists parties, display names are validated, and deletion waits for organised parties", async () => {
	const { DB, party, organiser, olivia } = await partyWithGuest();
	const account = await me(DB, organiser);
	assert.equal(account.data.user.email, "olivia@example.com");
	assert.deepEqual(account.data.parties.map(({ id, name, role, memberName }) => ({ id, name, role, memberName })),
		[{ id: party.id, name: "Acme Do", role: "organiser", memberName: "Olivia" }]);

	const patch = (body, cookie = organiser) => call(DB, "PATCH", "/api/auth/me", { headers: { Cookie: cookie }, body });
	assert.equal((await patch({ displayName: "Liv" })).data.user.displayName, "Liv");
	assert.equal((await patch({ displayName: "  " })).data.user.displayName, null);
	assert.equal((await patch({ displayName: "x".repeat(61) })).status, 400);
	assert.equal((await patch({ email: "new@example.com" })).status, 400);
	assert.equal((await call(DB, "PATCH", "/api/auth/me", { body: { displayName: "X" } })).status, 401);

	const refused = await call(DB, "DELETE", "/api/auth/me", { headers: { Cookie: organiser } });
	assert.equal(refused.status, 409);
	assert.match(refused.data.error, /Delete it first/);
	assert.equal((await call(DB, "DELETE", `/api/parties/${party.id}`, { headers: { Cookie: organiser } })).status, 200);

	// A guest's account goes; their membership stays (no longer linked) and sessions end.
	const { DB: DB2, party: party2, gus } = await partyWithGuest();
	const EMAIL = fakeEmail();
	await requestLink(DB2, EMAIL, { email: "gus@example.com", partyId: party2.id, memberId: gus.id }, { headers: { "X-Browser-Id": guestBrowser } });
	const gusCookie = sessionCookieFrom(await verify(DB2, EMAIL.lastToken(), { "X-Browser-Id": guestBrowser }));
	const removed = await call(DB2, "DELETE", "/api/auth/me", { headers: { Cookie: gusCookie } });
	assert.equal(removed.status, 200);
	assert.match(removed.headers.get("Set-Cookie"), /Max-Age=0/);
	assert.equal(DB2.sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'gus@example.com'").get().n, 0);
	assert.equal(DB2.sqlite.prepare("SELECT user_id FROM party_members WHERE id = ?").get(gus.id).user_id, null);
	assert.equal(DB2.sqlite.prepare("SELECT COUNT(*) AS n FROM magic_links WHERE email = 'gus@example.com'").get().n, 0);
	assert.equal((await me(DB2, gusCookie)).data.user, null);
	assert.equal((await call(DB2, "GET", `/api/parties/${party2.id}`, { browserId: guestBrowser })).data.me.id, gus.id, "the browser still knows them");
	assert.ok(olivia.id);
});

test("signed-in members vote once across devices on the party shortlist", async () => {
	const { DB, party, organiser, olivia } = await partyWithGuest();
	const venue = (id) => ({ id, type: "node", lat: 53.96, lon: -1.08, category: "restaurant", distance: 100, tags: { name: id } });
	const saved = await call(DB, "POST", "/api/searches", { browserId: organiserBrowser, body: {
		location: { label: "York, UK", lat: 53.96, lon: -1.08 }, groupSize: 10, radiusKm: 5, types: ["food"], partyId: party.id,
		results: { activities: [], food: [venue("r-1"), venue("r-2")], drinks: [] },
	} });
	assert.equal(saved.status, 201, saved.text);
	const path = `/api/searches/${saved.data.id}`;
	for (const venueId of ["r-1", "r-2"]) await call(DB, "POST", `${path}/shortlist`, { body: { venueId, action: "add" } });
	await call(DB, "POST", `${path}/votes`, { body: { venueId: "r-1", category: "food", voterId: organiserBrowser, voted: true } });
	await call(DB, "POST", `${path}/votes`, { headers: { Cookie: organiser }, body: { venueId: "r-2", category: "food", voterId: tabletBrowser, voted: true } });
	assert.deepEqual(DB.sqlite.prepare("SELECT voter_id, venue_id FROM category_votes").all().map((row) => ({ ...row })), [{ voter_id: `member:${olivia.id}`, venue_id: "r-2" }]);
});
