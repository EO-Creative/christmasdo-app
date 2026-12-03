/**
 * Linking party memberships to accounts, including the takeover paths found in review: links sent to
 * someone else's email, forwarded links (login CSRF), stale links after an unlink, scanners, signing
 * out, and rate-limit evasion.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import {
	GLOBAL_LINKS_WARN_PER_HOUR, MAX_LINKS_PER_EMAIL, MAX_LINKS_PER_EMAIL_NETWORK, MAX_LINKS_PER_EMAIL_PER_DAY, MAX_LINKS_PER_IP,
	MAX_LINKS_PER_NETWORK,
} from "./routes/auth.ts";
import { rateLimitAddress, rateLimitMailbox, rateLimitNetwork } from "./lib/auth.ts";
import {
	LOGIN_COOKIE, callApi as call, cookiePairFrom, fakeEmail, sessionCookieFrom, signIn,
} from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const malloryBrowser = "22222222-2222-4222-8222-222222222222";
const victorBrowser = "33333333-3333-4333-8333-333333333333";
const otherBrowser = "44444444-4444-4444-8444-444444444444";
const phoneBrowser = "55555555-5555-4555-8555-555555555555";

async function post(DB, path, body, headers = {}, EMAIL) {
	const response = await app.request(path, {
		method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
	}, { DB, EMAIL });
	const text = await response.text();
	return {
		status: response.status, data: text ? JSON.parse(text) : undefined,
		session: sessionCookieFrom(response), login: cookiePairFrom(response, LOGIN_COOKIE), headers: response.headers,
	};
}

/** Asks for a link from `browser`; returns the token and the browser's login-nonce cookie. */
async function requestLink(DB, body, browser, extraHeaders = {}) {
	const EMAIL = fakeEmail();
	const response = await post(DB, "/api/auth/magic-link", body, { ...(browser ? { "X-Browser-Id": browser } : {}), ...extraHeaders }, EMAIL);
	return { ...response, token: EMAIL.lastToken(), email: EMAIL.sent[0] };
}

const memberRow = (DB, id) => DB.sqlite.prepare("SELECT name, user_id, browser_id, claimable FROM party_members WHERE id = ?").get(id);

async function setup() {
	const DB = createTestD1();
	const organiser = await signIn(DB, "olivia@example.com");
	const created = await call(DB, "POST", "/api/parties", { adminToken: organiser, browserId: organiserBrowser, body: { name: "Acme Do", organiserName: "Olivia" } });
	const partyId = created.data.party.id;
	const mallory = (await call(DB, "POST", `/api/parties/${partyId}/members`, { browserId: malloryBrowser, body: { name: "Mallory" } })).data.member;
	const victor = (await call(DB, "POST", `/api/parties/${partyId}/members`, { browserId: victorBrowser, body: { name: "Victor" } })).data.member;
	return { DB, organiser, partyId, mallory, victor };
}

test("the requesting browser previews, confirms and links its own membership; other devices then recognise it", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: victor.id, returnTo: `/p/${partyId}` }, victorBrowser);
	assert.equal(link.status, 202);
	assert.match(link.login, /^__Host-cd_login=[\w-]{43}$/);
	const setCookie = link.headers.get("Set-Cookie");
	for (const flag of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=1200"]) assert.ok(setCookie.includes(flag), flag);
	assert.match(link.email.text, /use “Acme Do” as Victor on any of your devices/);
	assert.match(link.email.text, /\/auth\/verify#token=/);

	const headers = { "X-Browser-Id": victorBrowser, Cookie: link.login };
	const preview = await post(DB, "/api/auth/verify/preview", { token: link.token }, headers);
	assert.equal(preview.status, 200);
	assert.deepEqual(preview.data, { email: "v•••@example.com", membership: { partyName: "Acme Do", memberName: "Victor" } });
	assert.equal((await post(DB, "/api/auth/verify/preview", { token: link.token }, headers)).status, 200, "previews never consume");

	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, headers);
	assert.equal(verified.status, 200);
	assert.equal(verified.data.linked, true);
	assert.equal(verified.data.returnTo, `/p/${partyId}`);
	assert.equal(memberRow(DB, victor.id).user_id, verified.data.user.id);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM member_devices").get().n, 0, "verify never adds device rows");

	// A phone that signs in normally is Victor without joining.
	const phone = await signIn(DB, "victor@example.com", { headers: { "X-Browser-Id": phoneBrowser } });
	const onPhone = await call(DB, "GET", `/api/parties/${partyId}`, { browserId: phoneBrowser, headers: { Cookie: phone } });
	assert.deepEqual(onPhone.data.me, { id: victor.id, name: "Victor", hasAccount: true });
	assert.equal(onPhone.data.members.find((member) => member.id === victor.id).hasAccount, undefined, "hasAccount is for me and the organiser only");
	for (const response of [onPhone, await call(DB, "GET", `/api/parties/${partyId}/guests`, { browserId: phoneBrowser, headers: { Cookie: phone } })]) {
		assert.ok(!response.text.includes("@example.com") && !response.text.includes(verified.data.user.id));
	}
});

test("'Just sign me in' signs in without linking", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: victor.id }, victorBrowser);
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: false }, { "X-Browser-Id": victorBrowser, Cookie: link.login });
	assert.equal(verified.status, 200);
	assert.equal(verified.data.linked, false);
	assert.equal(memberRow(DB, victor.id).user_id, null);
});

test("review A: a link Mallory sends to Victor's inbox for her own row never makes Victor act as Mallory", async () => {
	const { DB, partyId, mallory, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: mallory.id }, malloryBrowser);
	assert.equal(link.status, 202);
	// Victor opens it in his own browser (no login nonce from Mallory's browser; he is a different member).
	const preview = await post(DB, "/api/auth/verify/preview", { token: link.token }, { "X-Browser-Id": victorBrowser });
	assert.equal(preview.data.membership, null, "no membership is offered");
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, { "X-Browser-Id": victorBrowser });
	assert.equal(verified.status, 200);
	assert.equal(verified.data.linked, false);
	assert.equal(memberRow(DB, mallory.id).user_id, null);
	const view = await call(DB, "GET", `/api/parties/${partyId}`, { browserId: victorBrowser, headers: { Cookie: verified.session } });
	assert.equal(view.data.me.id, victor.id, "Victor is still himself");
	await call(DB, "PUT", `/api/parties/${partyId}/guests/me`, { browserId: victorBrowser, headers: { Cookie: verified.session }, body: { dietaryNotes: "Nut allergy" } });
	const malloryView = await call(DB, "GET", `/api/parties/${partyId}/guests`, { browserId: malloryBrowser });
	assert.equal(malloryView.data.guests.find((guest) => guest.id === mallory.id).dietaryNotes, null);
	assert.ok(!malloryView.text.includes("Nut allergy"));
});

test("review A2: a fresh browser opening someone else's membership link is not attached to that member", async () => {
	const { DB, partyId, mallory } = await setup();
	const link = await requestLink(DB, { email: "mallory@example.com", partyId, memberId: mallory.id }, malloryBrowser);
	const fresh = "77777777-7777-4777-8777-777777777777";
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, { "X-Browser-Id": fresh });
	assert.equal(verified.data.linked, false, "different browser, no nonce: plain sign-in only");
	await app.request("/api/auth/sign-out", { method: "POST", headers: { Cookie: verified.session, "X-Browser-Id": fresh } }, { DB });
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: fresh })).data.me, null);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM member_devices").get().n, 0);
});

test("review B: a forwarded link (login CSRF) can't hand the victim's membership to the attacker", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "mallory@example.com" }, undefined);
	// The victim's browser opens Mallory's forwarded link: the preview shows whose account it is.
	const preview = await post(DB, "/api/auth/verify/preview", { token: link.token }, { "X-Browser-Id": victorBrowser });
	assert.deepEqual(preview.data, { email: "m•••@example.com", membership: null });
	const verified = await post(DB, "/api/auth/verify", { token: link.token }, { "X-Browser-Id": victorBrowser });
	const asMallory = { browserId: victorBrowser, headers: { Cookie: verified.session } };
	// Renaming no longer links the account.
	assert.equal((await call(DB, "POST", `/api/parties/${partyId}/members`, { ...asMallory, body: { name: "Victor B" } })).status, 200);
	assert.equal(memberRow(DB, victor.id).user_id, null);
	const attacker = await signIn(DB, "mallory@example.com", { headers: { "X-Browser-Id": otherBrowser } });
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: otherBrowser, headers: { Cookie: attacker } })).data.me, null);
});

test("linking an existing browser membership is an explicit, guarded step", async () => {
	const { DB, partyId, victor, mallory } = await setup();
	const path = `/api/parties/${partyId}/members/me/link-account`;
	const cookie = await signIn(DB, "victor@example.com");
	assert.equal((await call(DB, "POST", path, { browserId: victorBrowser })).status, 401);
	assert.equal((await call(DB, "POST", path, { headers: { Cookie: cookie }, browserId: "88888888-8888-4888-8888-888888888888" })).status, 403);
	const linked = await call(DB, "POST", path, { headers: { Cookie: cookie }, browserId: victorBrowser });
	assert.equal(linked.status, 200, linked.text);
	assert.deepEqual(linked.data.member, { id: victor.id, name: "Victor", hasAccount: true });
	assert.equal((await call(DB, "POST", path, { headers: { Cookie: cookie }, browserId: victorBrowser })).status, 409, "already linked");
	// One membership per account per party.
	assert.equal((await call(DB, "POST", path, { headers: { Cookie: cookie }, browserId: malloryBrowser })).status, 409);
	assert.equal(memberRow(DB, mallory.id).user_id, null);
	// Someone else's account can't link a row that already has an account.
	const sam = await signIn(DB, "sam@example.com");
	assert.equal((await call(DB, "POST", path, { headers: { Cookie: sam }, browserId: victorBrowser })).status, 409);
});

test("review D: unlinking or re-opening a row revokes pending membership links", async () => {
	const { DB, organiser, partyId } = await setup();
	const bob = (await call(DB, "POST", `/api/parties/${partyId}/guests`, { adminToken: organiser, browserId: organiserBrowser, body: { name: "Bob" } })).data.guest;
	const claimer = "99999999-9999-4999-8999-999999999999";
	assert.equal((await call(DB, "POST", `/api/parties/${partyId}/guests/${bob.id}/claim`, { browserId: claimer })).status, 200);
	const link = await requestLink(DB, { email: "claimer@example.com", partyId, memberId: bob.id }, claimer);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM magic_links WHERE member_id = ?").get(bob.id).n, 1);
	assert.equal((await call(DB, "POST", `/api/parties/${partyId}/guests/${bob.id}/unlink`, { adminToken: organiser, body: { reopen: true } })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM magic_links WHERE member_id = ?").get(bob.id).n, 0, "revoked");
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, { "X-Browser-Id": claimer, Cookie: link.login });
	assert.equal(verified.status, 200, "still a valid sign-in");
	assert.equal(verified.data.linked, false);
	assert.deepEqual({ ...memberRow(DB, bob.id) }, { name: "Bob", user_id: null, browser_id: null, claimable: 1 });
});

test("a link is not linked after its requester no longer owns the row, or for an account already in the party", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: victor.id }, victorBrowser);
	// Victor's account joined from another browser meanwhile: merging is out of scope.
	const other = await signIn(DB, "victor@example.com");
	const joined = await call(DB, "POST", `/api/parties/${partyId}/members`, { browserId: otherBrowser, headers: { Cookie: other }, body: { name: "Victor T" } });
	assert.equal(joined.status, 201);
	const headers = { "X-Browser-Id": victorBrowser, Cookie: link.login };
	assert.equal((await post(DB, "/api/auth/verify/preview", { token: link.token }, headers)).data.membership, null);
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, headers);
	assert.equal(verified.data.linked, false);
	assert.equal(memberRow(DB, victor.id).user_id, null);
});

test("verify is atomic and single use even when both clicks ask to link", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: victor.id }, victorBrowser);
	const headers = { "X-Browser-Id": victorBrowser, Cookie: link.login };
	const results = await Promise.all([1, 2].map(() => post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, headers)));
	assert.deepEqual(results.map((result) => result.status).sort(), [200, 400]);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM sessions").get().n, 2, "the organiser's and exactly one new session");
	assert.equal((await post(DB, "/api/auth/verify/preview", { token: link.token }, headers)).status, 400);
});

test("review 6: signing out makes this browser forget account-linked memberships", async () => {
	const { DB, partyId, victor } = await setup();
	const link = await requestLink(DB, { email: "victor@example.com", partyId, memberId: victor.id }, victorBrowser);
	const verified = await post(DB, "/api/auth/verify", { token: link.token, linkMembership: true }, { "X-Browser-Id": victorBrowser, Cookie: link.login });
	assert.equal(verified.data.linked, true);
	await post(DB, "/api/auth/sign-out", {}, { Cookie: verified.session, "X-Browser-Id": victorBrowser });
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: victorBrowser })).data.me, null);
	assert.equal(memberRow(DB, victor.id).browser_id, null);
	const again = await signIn(DB, "victor@example.com");
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: victorBrowser, headers: { Cookie: again } })).data.me.id, victor.id);
});

test("review 7: shortlist votes ignore a browser row owned by a different signed-in account", async () => {
	const { DB, partyId, victor } = await setup();
	const victorCookie = await signIn(DB, "victor@example.com");
	await call(DB, "POST", `/api/parties/${partyId}/members/me/link-account`, { headers: { Cookie: victorCookie }, browserId: victorBrowser });
	const venue = { id: "r-1", type: "node", lat: 53.96, lon: -1.08, category: "restaurant", distance: 100, tags: { name: "R" } };
	const saved = await call(DB, "POST", "/api/searches", { browserId: organiserBrowser, body: {
		location: { label: "York, UK", lat: 53.96, lon: -1.08 }, groupSize: 10, radiusKm: 5, types: ["food"], partyId,
		results: { activities: [], food: [venue], drinks: [] },
	} });
	await call(DB, "POST", `/api/searches/${saved.data.id}/shortlist`, { body: { venueId: "r-1", action: "add" } });
	const sam = await signIn(DB, "sam@example.com");
	await call(DB, "POST", `/api/searches/${saved.data.id}/votes`, { headers: { Cookie: sam }, body: { venueId: "r-1", category: "food", voterId: victorBrowser, voted: true } });
	const voters = DB.sqlite.prepare("SELECT voter_id FROM category_votes").all().map((row) => row.voter_id);
	assert.deepEqual(voters, [victorBrowser], `not member:${victor.id}`);
});

test("review 10: cross-site fetch metadata and non-JSON bodies are refused", async () => {
	const DB = createTestD1();
	const send = (headers, body) => app.request("/api/auth/magic-link", { method: "POST", headers, body }, { DB, EMAIL: fakeEmail() });
	assert.equal((await send({ "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }, JSON.stringify({ email: "a@example.com" }))).status, 403);
	assert.equal((await send({ "Content-Type": "application/json", "Sec-Fetch-Site": "same-site" }, JSON.stringify({ email: "a@example.com" }))).status, 403);
	assert.equal((await send({ "Content-Type": "text/plain" }, JSON.stringify({ email: "a@example.com" }))).status, 415);
	assert.equal((await send({ "Content-Type": "application/x-www-form-urlencoded" }, "email=a@example.com")).status, 415);
	assert.equal((await send({ "Content-Type": "application/json", "Sec-Fetch-Site": "same-origin" }, JSON.stringify({ email: "a@example.com" }))).status, 202);
	assert.equal((await app.request("/api/auth/sign-out", { method: "POST" }, { DB })).status, 200, "empty bodies need no Content-Type");
});

test("review 5: rate limits can't be dodged with +tags, Gmail dots, IPv6 addresses in one /64 or a /24", async () => {
	assert.equal(rateLimitMailbox("Vic.Tor+party@googlemail.com"), "victor@gmail.com");
	assert.equal(rateLimitMailbox("first.last+x@example.com"), "first.last@example.com");
	assert.equal(rateLimitNetwork("2001:db8:1:2::5"), rateLimitNetwork("2001:0db8:0001:0002:ffff::1"));
	assert.notEqual(rateLimitNetwork("2001:db8:1:2::5"), rateLimitNetwork("2001:db8:1:3::5"));
	assert.equal(rateLimitNetwork("203.0.113.9"), "203.0.113.0/24");
	assert.equal(rateLimitAddress("2001:0db8::0001"), rateLimitAddress("2001:db8:0:0:0:0:0:1"));

	// One network, many spellings of one mailbox: five an hour.
	const DB = createTestD1();
	const codes = [];
	for (let index = 0; index < 30; index++) {
		const response = await requestLink(DB, { email: `vic.tor+${index}@gmail.com` }, undefined, { "CF-Connecting-IP": `2001:db8:1:2::${index.toString(16)}` });
		codes.push(response.status);
	}
	assert.equal(codes.filter((status) => status === 202).length, MAX_LINKS_PER_EMAIL_NETWORK, "five per mailbox per network per hour");

	// Every address in a /64 (or a /24) shares the network budget.
	for (const address of [(index) => `2001:db8:9:9::${index.toString(16)}`, (index) => `198.51.100.${index}`]) {
		const DB2 = createTestD1();
		const network = [];
		for (let index = 0; index <= MAX_LINKS_PER_NETWORK; index++) {
			network.push((await requestLink(DB2, { email: `person${index}@example.com` }, undefined, { "CF-Connecting-IP": address(index + 1) })).status);
		}
		assert.equal(network.filter((status) => status === 202).length, MAX_LINKS_PER_NETWORK);
		assert.equal(network.at(-1), 429);
	}
	// A single address is limited sooner.
	const DB3 = createTestD1();
	const single = [];
	for (let index = 0; index <= MAX_LINKS_PER_IP; index++) {
		single.push((await requestLink(DB3, { email: `p${index}@example.com` }, undefined, { "CF-Connecting-IP": "203.0.113.9" })).status);
	}
	assert.equal(single.at(-1), 429);
});

test("review 5 (re-review): an attacker's network can't lock a victim out; no global cap blocks everyone", async () => {
	const DB = createTestD1();
	const attacker = [];
	for (let index = 0; index < 11; index++) {
		attacker.push((await requestLink(DB, { email: `v.i.c.t.o.r+${index}@gmail.com` }, undefined, { "CF-Connecting-IP": "203.0.113.9" })).status);
	}
	assert.equal(attacker.filter((status) => status === 429).length, 11 - MAX_LINKS_PER_EMAIL_NETWORK);
	const victim = await requestLink(DB, { email: "victor@gmail.com" }, undefined, { "CF-Connecting-IP": "198.51.100.1" });
	assert.equal(victim.status, 202, "the real owner on their own network still gets a link");

	// Many networks hammering the service: a warning, never a 503 for everyone else.
	const DB2 = createTestD1();
	const warnings = [];
	const originalWarn = console.warn;
	console.warn = (...args) => warnings.push(args.join(" "));
	try {
		for (let index = 0; index <= GLOBAL_LINKS_WARN_PER_HOUR; index++) {
			await requestLink(DB2, { email: `x${index}@example.com` }, undefined, { "CF-Connecting-IP": `10.${Math.floor(index / 50)}.${index % 50}.1` });
		}
		const organiser = await requestLink(DB2, { email: "organiser@example.com" }, undefined, { "CF-Connecting-IP": "192.0.2.77" });
		assert.equal(organiser.status, 202);
	} finally {
		console.warn = originalWarn;
	}
	assert.equal(warnings.length, 1);
	assert.ok(!warnings[0].includes("@"));
});

test("review 5: per-mailbox hourly and daily caps from anywhere", async () => {
	const DB = createTestD1();
	const now = Date.now();
	const { hashToken } = await import("./lib/party-auth.ts");
	const mailbox = await hashToken("daily@example.com");
	const day = Math.floor(now / 86_400_000) * 86_400_000;
	DB.sqlite.prepare("INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, ?)").run(`email-day:${mailbox}`, day, MAX_LINKS_PER_EMAIL_PER_DAY);
	assert.equal((await requestLink(DB, { email: "daily@example.com" }, undefined, { "CF-Connecting-IP": "192.0.2.1" })).status, 429);
	const hour = Math.floor(now / 3_600_000) * 3_600_000;
	const other = await hashToken("hourly@example.com");
	DB.sqlite.prepare("INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, ?)").run(`email:${other}`, hour, MAX_LINKS_PER_EMAIL);
	assert.equal((await requestLink(DB, { email: "hourly@example.com" }, undefined, { "CF-Connecting-IP": "192.0.2.1" })).status, 429);
});

test("re-review 2: a signed-in account whose place differs from this browser's gets a browserMember hint", async () => {
	const { DB, partyId, mallory, victor } = await setup();
	const malloryCookie = await signIn(DB, "mallory@example.com");
	await call(DB, "POST", `/api/parties/${partyId}/members/me/link-account`, { headers: { Cookie: malloryCookie }, browserId: malloryBrowser });
	// Mallory's session ends up on Victor's browser (forwarded link / shared computer).
	const view = await call(DB, "GET", `/api/parties/${partyId}`, { browserId: victorBrowser, headers: { Cookie: malloryCookie } });
	assert.equal(view.data.me.id, mallory.id);
	assert.deepEqual(view.data.browserMember, { id: victor.id, name: "Victor" });
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: victorBrowser })).data.browserMember, null, "signed out: no hint");
	assert.equal((await call(DB, "GET", `/api/parties/${partyId}`, { browserId: malloryBrowser, headers: { Cookie: malloryCookie } })).data.browserMember, null);
});

test("re-review 3: joining with the name of someone who has an account here asks them to sign in", async () => {
	const { DB, partyId } = await setup();
	const cookie = await signIn(DB, "victor@example.com");
	await call(DB, "POST", `/api/parties/${partyId}/members/me/link-account`, { headers: { Cookie: cookie }, browserId: victorBrowser });
	// Victor signs out on this browser (it forgets him), then tries to join again by name.
	await post(DB, "/api/auth/sign-out", {}, { Cookie: cookie, "X-Browser-Id": victorBrowser });
	const again = await call(DB, "POST", `/api/parties/${partyId}/members`, { browserId: victorBrowser, body: { name: "victor" } });
	assert.equal(again.status, 409);
	assert.match(again.data.error, /Victor is already in this party with an account\. If that’s you, sign in/);
	assert.equal((await call(DB, "POST", `/api/parties/${partyId}/members`, { browserId: victorBrowser, body: { name: "Victor 2" } })).status, 201);
});
