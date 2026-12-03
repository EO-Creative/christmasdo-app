import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import app from "./index.ts";
import { requireAdmin, requireMember, timingSafeEqual } from "./lib/party-auth.ts";
import { callApi, makeLegacyParty, signIn } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const guestBrowser = "22222222-2222-4222-8222-222222222222";
const strangerBrowser = "33333333-3333-4333-8333-333333333333";
const missingParty = "44444444-4444-4444-8444-444444444444";

const call = callApi;

async function createParty(DB, overrides = {}) {
	const response = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser,
		body: { name: "Acme Christmas Do", organiserName: "Olivia", ...overrides },
	});
	assert.equal(response.status, 201, response.text);
	return response.data;
}

const snapshot = {
	location: { label: "York, UK", lat: 53.96, lon: -1.08 },
	groupSize: 10,
	radiusKm: 5,
	types: ["food"],
	results: {
		activities: [],
		food: [{ id: "restaurant-1", type: "node", lat: 53.96, lon: -1.08, category: "restaurant", distance: 100, tags: { name: "Test Restaurant" } }],
		drinks: [],
	},
};

test("test D1 applies every migration with foreign keys and D1 result shapes", async () => {
	const DB = createTestD1();
	const tables = DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
	for (const table of ["searches", "shortlist", "category_votes", "venue_cache", "ai_daily_usage", "parties", "party_members"]) {
		assert.ok(tables.includes(table), `missing ${table}`);
	}
	assert.equal(await DB.prepare("PRAGMA foreign_keys").first("foreign_keys"), 1);

	const inserted = await DB.prepare("INSERT INTO ai_daily_usage (day, requests) VALUES (?, ?)").bind("2026-12-01", 3).run();
	assert.equal(inserted.success, true);
	assert.equal(inserted.meta.changes, 1);
	assert.deepEqual(await DB.prepare("SELECT day, requests FROM ai_daily_usage").first(), { day: "2026-12-01", requests: 3 });
	assert.equal(await DB.prepare("SELECT requests FROM ai_daily_usage WHERE day = ?").bind("2026-12-01").first("requests"), 3);
	assert.equal(await DB.prepare("SELECT * FROM ai_daily_usage WHERE day = ?").bind("1999-01-01").first(), null);
	assert.deepEqual((await DB.prepare("SELECT day FROM ai_daily_usage").all()).results, [{ day: "2026-12-01" }]);
	assert.deepEqual(await DB.prepare("SELECT day, requests FROM ai_daily_usage").raw(), [["2026-12-01", 3]]);

	await assert.rejects(DB.batch([
		DB.prepare("INSERT INTO ai_daily_usage (day, requests) VALUES (?, ?)").bind("2026-12-02", 1),
		DB.prepare("INSERT INTO ai_daily_usage (day, requests) VALUES (?, ?)").bind("2026-12-01", 1),
	]));
	assert.equal(await DB.prepare("SELECT COUNT(*) AS count FROM ai_daily_usage").first("count"), 1, "batch rolls back atomically");
	await assert.rejects(DB.prepare("INSERT INTO party_members (id, party_id, name, created_at) VALUES ('m', 'nope', 'x', 1)").run(), /FOREIGN KEY/);
});

test("creating a party needs a signed-in organiser, issues no admin token and adds the organiser", async () => {
	const DB = createTestD1();
	const body = { name: "Acme Christmas Do", organiserName: "Olivia" };
	const signedOut = await call(DB, "POST", "/api/parties", { browserId: organiserBrowser, headers: { Cookie: "" }, body });
	assert.equal(signedOut.status, 401);
	assert.match(signedOut.data.error, /Sign in/);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM parties").get().n, 0);

	const cookie = await signIn(DB, "olivia@example.com");
	const response = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser, headers: { Cookie: cookie },
		body: { ...body, eventDate: "2026-12-18", startTime: "19:30", areaLabel: "Leeds, UK", areaLat: 53.8, areaLon: -1.55,
			budgetPerHeadPence: 4500, notes: "Dress code: festive jumpers\nBring a secret santa gift." },
	});
	assert.equal(response.status, 201, response.text);
	const created = response.data;
	assert.deepEqual(Object.keys(created).sort(), ["member", "party"], "no admin token for account-run parties");
	assert.equal(created.party.name, "Acme Christmas Do");
	assert.equal(created.party.eventDate, "2026-12-18");
	assert.equal(created.party.startTime, "19:30");
	assert.equal(created.party.budgetPerHeadPence, 4500);
	assert.equal(created.party.currency, "GBP");
	assert.equal(created.party.activeSearchId, null);
	assert.equal(created.member.name, "Olivia");
	assert.ok(!JSON.stringify(created.party).includes("hash"));

	const user = DB.sqlite.prepare("SELECT id FROM users WHERE email = 'olivia@example.com'").get();
	const row = DB.sqlite.prepare("SELECT * FROM parties").get();
	assert.equal(row.organiser_user_id, user.id);
	assert.match(row.admin_token_hash, /^[\da-f]{64}$/, "an unusable random hash fills the legacy column");
	assert.ok(!response.text.includes("@") && !response.text.includes("hash"));
	const member = DB.sqlite.prepare("SELECT * FROM party_members").get();
	assert.equal(member.browser_id, organiserBrowser);
	assert.equal(member.user_id, user.id);
	assert.equal(member.id, created.member.id);
});

test("party creation validates identity, fields and formats", async () => {
	const DB = createTestD1();
	const base = { name: "Party", organiserName: "Olivia" };
	const missingIdentity = await call(DB, "POST", "/api/parties", { body: base });
	assert.equal(missingIdentity.status, 400);
	assert.match(missingIdentity.data.error, /browser identity/i);
	assert.equal((await call(DB, "POST", "/api/parties", { body: base, browserId: "not-a-uuid" })).status, 400);
	assert.equal((await call(DB, "POST", "/api/parties", { body: "{oops", browserId: organiserBrowser })).status, 400);
	assert.equal((await call(DB, "POST", "/api/parties", { body: [], browserId: organiserBrowser })).status, 400);

	const invalid = [
		{ name: "" }, { name: "   " }, { name: "x".repeat(101) }, { name: 42 }, { name: "Bad\u0000name" },
		{ organiserName: undefined }, { organiserName: "y".repeat(61) },
		{ eventDate: "2026-02-30" }, { eventDate: "18/12/2026" }, { eventDate: "1999-12-18" },
		{ startTime: "24:00" }, { startTime: "7pm" },
		{ areaLat: 91, areaLon: 0, areaLabel: "X" }, { areaLat: 50, areaLabel: "Half" }, { areaLat: 50, areaLon: 1 },
		{ budgetPerHeadPence: -1 }, { budgetPerHeadPence: 10.5 }, { budgetPerHeadPence: "4500" }, { budgetPerHeadPence: 1_000_001 },
		{ currency: "gbp" }, { currency: "POUNDS" }, { notes: "n".repeat(1001) }, { unexpected: true },
	];
	for (const overrides of invalid) {
		const response = await call(DB, "POST", "/api/parties", { browserId: organiserBrowser, body: { ...base, ...overrides } });
		assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(overrides)}: ${response.text}`);
		assert.equal(typeof response.data.error, "string");
	}
	const tooLarge = await call(DB, "POST", "/api/parties", { browserId: organiserBrowser, body: { ...base, notes: "n".repeat(20_000) } });
	assert.equal(tooLarge.status, 413);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS count FROM parties").get().count, 0);

	const blanks = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser, body: { ...base, name: "  Trimmed  ", eventDate: "", areaLabel: " ", notes: null, currency: "EUR" },
	});
	assert.equal(blanks.status, 201);
	assert.equal(blanks.data.party.name, "Trimmed");
	assert.equal(blanks.data.party.eventDate, null);
	assert.equal(blanks.data.party.areaLabel, null);
	assert.equal(blanks.data.party.currency, "EUR");
});

test("reading a party reports members, the caller's membership and admin status without secrets", async () => {
	const DB = createTestD1();
	const { party, adminToken, member } = await createParty(DB);

	const anonymous = await call(DB, "GET", `/api/parties/${party.id}`);
	assert.equal(anonymous.status, 200);
	assert.equal(anonymous.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(anonymous.data.members, [{ id: member.id, name: "Olivia", onApp: true }], "hasAccount is only shown to the organiser");
	assert.equal(anonymous.data.organiserSecured, true);
	assert.equal(anonymous.data.me, null);
	assert.equal(anonymous.data.isAdmin, false);
	assert.equal(anonymous.data.party.activeSearchId, null);
	assert.ok(!anonymous.text.includes("admin_token") && !anonymous.text.includes(organiserBrowser));

	const organiser = await call(DB, "GET", `/api/parties/${party.id}`, { browserId: organiserBrowser, adminToken });
	assert.deepEqual(organiser.data.me, { id: member.id, name: "Olivia", hasAccount: true });
	assert.equal(organiser.data.isAdmin, true);
	assert.equal(organiser.data.members[0].hasAccount, true, "the organiser sees who has an account");

	const wrongToken = await call(DB, "GET", `/api/parties/${party.id}`, { adminToken: "A".repeat(43) });
	assert.equal(wrongToken.data.isAdmin, false);
	const malformedToken = await call(DB, "GET", `/api/parties/${party.id}`, { adminToken: "short" });
	assert.equal(malformedToken.status, 200);
	assert.equal(malformedToken.data.isAdmin, false);

	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}`)).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/not-a-uuid")).status, 400);
	assert.equal((await call(DB, "GET", `/api/parties/${party.id}`, { browserId: "nope" })).status, 400);
});

test("only the organiser can update party details, partially and with validation", async () => {
	const DB = createTestD1();
	const { party, adminToken } = await createParty(DB, { notes: "Old notes", budgetPerHeadPence: 3000 });
	const path = `/api/parties/${party.id}`;

	assert.equal((await call(DB, "PATCH", path, { body: { name: "Hacked" } })).status, 403);
	assert.equal((await call(DB, "PATCH", path, { body: { name: "Hacked" }, browserId: organiserBrowser })).status, 403,
		"membership alone is not admin");
	assert.equal((await call(DB, "PATCH", path, { body: { name: "Hacked" }, adminToken: "B".repeat(43) })).status, 403);
	assert.equal((await call(DB, "PATCH", `/api/parties/${missingParty}`, { body: { name: "X" }, adminToken })).status, 404);

	const updated = await call(DB, "PATCH", path, {
		adminToken, body: { name: "Renamed Do", eventDate: "2026-12-19", areaLabel: "York", areaLat: 53.96, areaLon: -1.08, notes: null },
	});
	assert.equal(updated.status, 200, updated.text);
	assert.equal(updated.data.party.name, "Renamed Do");
	assert.equal(updated.data.party.eventDate, "2026-12-19");
	assert.equal(updated.data.party.notes, null);
	assert.equal(updated.data.party.budgetPerHeadPence, 3000, "untouched fields are kept");
	assert.ok(updated.data.party.updatedAt >= party.updatedAt);
	assert.ok(!updated.text.includes("hash"));

	for (const body of [{}, { name: null }, { name: "" }, { startTime: "25:00" }, { areaLabel: null }, { areaLat: null }, { adminTokenHash: "x" }]) {
		const response = await call(DB, "PATCH", path, { adminToken, body });
		assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
	}
	const cleared = await call(DB, "PATCH", path, { adminToken, body: { areaLabel: null, areaLat: null, areaLon: null } });
	assert.equal(cleared.status, 200);
	assert.equal(cleared.data.party.areaLat, null);
});

test("joining is idempotent per browser, renames, and respects the member cap", async () => {
	const DB = createTestD1();
	const { party } = await createParty(DB);
	const path = `/api/parties/${party.id}/members`;

	assert.equal((await call(DB, "POST", path, { body: { name: "Gus" } })).status, 400, "identity required");
	assert.equal((await call(DB, "POST", path, { body: { name: "" }, browserId: guestBrowser })).status, 400);
	assert.equal((await call(DB, "POST", path, { body: { name: "Gus", role: "admin" }, browserId: guestBrowser })).status, 400);
	assert.equal((await call(DB, "POST", `/api/parties/${missingParty}/members`, { body: { name: "Gus" }, browserId: guestBrowser })).status, 404);

	const joined = await call(DB, "POST", path, { body: { name: "Gus" }, browserId: guestBrowser });
	assert.equal(joined.status, 201);
	assert.equal(joined.data.member.name, "Gus");
	const renamed = await call(DB, "POST", path, { body: { name: "Gus the Elf" }, browserId: guestBrowser });
	assert.equal(renamed.status, 200);
	assert.equal(renamed.data.member.id, joined.data.member.id);

	const view = await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser });
	assert.deepEqual(view.data.me, { id: joined.data.member.id, name: "Gus the Elf", hasAccount: false });
	assert.deepEqual(view.data.members.map((member) => member.name), ["Olivia", "Gus the Elf"]);

	const insert = DB.sqlite.prepare("INSERT INTO party_members (id, party_id, browser_id, name, created_at) VALUES (?, ?, NULL, ?, ?)");
	for (let index = 2; index < 200; index++) insert.run(crypto.randomUUID(), party.id, `Guest ${index}`, Date.now() + index);
	const full = await call(DB, "POST", path, { body: { name: "Late" }, browserId: strangerBrowser });
	assert.equal(full.status, 409);
	assert.match(full.data.error, /full/);
	assert.equal((await call(DB, "POST", path, { body: { name: "Gus again" }, browserId: guestBrowser })).status, 200,
		"existing members can still rename when the party is full");
});

test("members can leave, the organiser can remove anyone, and others cannot", async () => {
	const DB = createTestD1();
	const { party, adminToken, member: organiser } = await createParty(DB);
	const join = async (browserId, name) =>
		(await call(DB, "POST", `/api/parties/${party.id}/members`, { body: { name }, browserId })).data.member;
	const gus = await join(guestBrowser, "Gus");
	const sam = await join(strangerBrowser, "Sam");
	const path = (memberId) => `/api/parties/${party.id}/members/${memberId}`;

	assert.equal((await call(DB, "DELETE", path(sam.id), { browserId: guestBrowser })).status, 403);
	assert.equal((await call(DB, "DELETE", path(sam.id))).status, 403);
	assert.equal((await call(DB, "DELETE", path("bad"), { adminToken })).status, 400);
	assert.equal((await call(DB, "DELETE", path(missingParty), { adminToken })).status, 404);

	assert.equal((await call(DB, "DELETE", path(gus.id), { browserId: guestBrowser })).status, 200, "self-removal");
	assert.equal((await call(DB, "DELETE", path(sam.id), { adminToken })).status, 200, "organiser removal");
	const view = await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser });
	assert.deepEqual(view.data.members, [{ id: organiser.id, name: "Olivia", onApp: true }]);
	assert.equal(view.data.me, null);

	DB.sqlite.prepare("DELETE FROM parties WHERE id = ?").run(party.id);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS count FROM party_members").get().count, 0, "members cascade with the party");
});

test("saving a search with a partyId links it and makes it the party's active shortlist", async () => {
	const DB = createTestD1();
	const { party, adminToken } = await createParty(DB);
	const save = (body, browserId) => call(DB, "POST", "/api/searches", { body, browserId });

	assert.equal((await save({ ...snapshot, partyId: "nope" }, organiserBrowser)).status, 400);
	assert.equal((await save({ ...snapshot, partyId: missingParty }, organiserBrowser)).status, 404);
	assert.equal((await save({ ...snapshot, partyId: party.id })).status, 403, "only members can set the shortlist");
	assert.equal((await save({ ...snapshot, partyId: party.id }, strangerBrowser)).status, 403);

	const standalone = await save(snapshot);
	assert.equal(standalone.status, 201);
	assert.equal(DB.sqlite.prepare("SELECT party_id FROM searches WHERE id = ?").get(standalone.data.id).party_id, null);

	const linked = await save({ ...snapshot, partyId: party.id }, organiserBrowser);
	assert.equal(linked.status, 201, linked.text);
	assert.equal(DB.sqlite.prepare("SELECT party_id FROM searches WHERE id = ?").get(linked.data.id).party_id, party.id);
	const view = await call(DB, "GET", `/api/parties/${party.id}`);
	assert.equal(view.data.party.activeSearchId, linked.data.id);

	const shared = await call(DB, "GET", `/api/searches/${linked.data.id}`);
	assert.equal(shared.status, 200);
	assert.equal("partyId" in shared.data.snapshot, false, "partyId is not stored inside the snapshot");

	// Shortlist and votes work against real SQL for party searches too.
	const searchPath = `/api/searches/${linked.data.id}`;
	assert.equal((await call(DB, "POST", `${searchPath}/shortlist`, { body: { venueId: "restaurant-1", action: "add" } })).status, 200);
	assert.equal((await call(DB, "POST", `${searchPath}/votes`, {
		body: { venueId: "restaurant-1", category: "food", voterId: guestBrowser, voted: true },
	})).status, 200);
	const votes = await call(DB, "GET", `${searchPath}?voterId=${guestBrowser}`);
	assert.deepEqual(votes.data.shortlist[0].votes, { activities: 0, food: 1, drinks: 0 });
	assert.deepEqual(votes.data.shortlist[0].votedByMe, ["food"]);

	// The organiser can reset or restore the active search, but only to one of this party's searches.
	assert.equal((await call(DB, "PATCH", `/api/parties/${party.id}`, { adminToken, body: { activeSearchId: standalone.data.id } })).status, 404);
	const reset = await call(DB, "PATCH", `/api/parties/${party.id}`, { adminToken, body: { activeSearchId: null } });
	assert.equal(reset.data.party.activeSearchId, null);
	const restored = await call(DB, "PATCH", `/api/parties/${party.id}`, { adminToken, body: { activeSearchId: linked.data.id } });
	assert.equal(restored.data.party.activeSearchId, linked.data.id);
});

test("auth helpers compose into feature routes with consistent JSON errors", async () => {
	const DB = createTestD1();
	const { party, adminToken } = await createParty(DB);
	const feature = new Hono();
	feature.get("/", async (c) => {
		const member = await requireMember(c, c.req.param("partyId"));
		return c.json({ hello: member.name });
	});
	feature.post("/", async (c) => {
		const found = await requireAdmin(c, c.req.param("partyId"));
		return c.json({ id: found.id });
	});
	const featureApp = new Hono().route("/api/parties/:partyId/feature", feature);
	const request = async (method, partyId, headers = {}) => {
		const response = await featureApp.request(`/api/parties/${partyId}/feature`, { method, headers }, { DB });
		return { status: response.status, data: await response.json() };
	};

	assert.deepEqual(await request("GET", party.id, { "X-Browser-Id": organiserBrowser }), { status: 200, data: { hello: "Olivia" } });
	assert.deepEqual(await request("GET", party.id, { "X-Browser-Id": guestBrowser }), { status: 403, data: { error: "Join this party first." } });
	assert.equal((await request("GET", party.id)).status, 403);
	assert.equal((await request("GET", missingParty, { "X-Browser-Id": guestBrowser })).status, 404);
	assert.equal((await request("GET", "bad", { "X-Browser-Id": guestBrowser })).status, 400);
	assert.deepEqual(await request("POST", party.id, { Cookie: adminToken }), { status: 200, data: { id: party.id } });
	assert.deepEqual(await request("GET", party.id, { Cookie: adminToken }), { status: 200, data: { hello: "Olivia" } }, "the account is the member");
	assert.equal((await request("POST", party.id, { "X-Browser-Id": organiserBrowser })).status, 403);
	const legacyToken = await makeLegacyParty(DB, party.id);
	assert.deepEqual(await request("POST", party.id, { "X-Party-Admin": legacyToken }), { status: 200, data: { id: party.id } });

	assert.equal(timingSafeEqual("abc", "abc"), true);
	assert.equal(timingSafeEqual("abc", "abd"), false);
	assert.equal(timingSafeEqual("abc", "abcd"), false);
});

test("party routes require D1 and unknown API routes return JSON errors", async () => {
	const noDb = await app.request("/api/parties", {
		method: "POST", headers: { "Content-Type": "application/json", "X-Browser-Id": organiserBrowser },
		body: JSON.stringify({ name: "X", organiserName: "Y" }),
	}, {});
	assert.equal(noDb.status, 503);
	assert.match((await noDb.json()).error, /not configured/);

	const missing = await app.request("/api/does-not-exist", {}, {});
	assert.equal(missing.status, 404);
	assert.deepEqual(await missing.json(), { error: "Not found." });
});
