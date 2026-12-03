import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const strangerBrowser = "99999999-9999-4999-8999-999999999999";
const missingParty = "44444444-4444-4444-8444-444444444444";
const browserFor = (index) => `2222222${index}-2222-4222-8222-222222222222`;

async function call(DB, method, path, { body, browserId, adminToken, headers = {} } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(browserId ? { "X-Browser-Id": browserId } : {}),
			...(adminToken ? { "X-Party-Admin": adminToken } : {}),
			...headers,
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
	}, { DB });
	const text = await response.text();
	return { status: response.status, headers: response.headers, text, data: text ? JSON.parse(text) : undefined };
}

/** Creates a party (organiser Olivia) plus guests, each with their own browser. */
async function setup(DB, guestNames = ["Priya", "Sam", "Tom"]) {
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser, body: { name: "Acme Do", organiserName: "Olivia" },
	});
	assert.equal(created.status, 201, created.text);
	const { party, adminToken, member } = created.data;
	const people = [{ name: "Olivia", browserId: organiserBrowser, id: member.id }];
	for (const [index, name] of guestNames.entries()) {
		const browserId = browserFor(index);
		const joined = await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId, body: { name } });
		assert.equal(joined.status, 201, joined.text);
		people.push({ name, browserId, id: joined.data.member.id });
	}
	const base = `/api/parties/${party.id}/santa`;
	const byName = Object.fromEntries(people.map((person) => [person.name, person]));
	return { party, adminToken, people, byName, base };
}

async function joinAll(DB, ctx) {
	for (const person of ctx.people) {
		const joined = await call(DB, "POST", `${ctx.base}/participants`, { browserId: person.browserId });
		assert.equal(joined.status, 201, joined.text);
	}
}

const assignmentRows = (DB) => DB.sqlite.prepare("SELECT * FROM santa_assignments").all();

test("the santa tables exist with their constraints", () => {
	const DB = createTestD1();
	const tables = DB.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'santa_%' ORDER BY name").all().map((row) => row.name);
	assert.deepEqual(tables, ["santa_assignments", "santa_exclusions", "santa_participants", "santa_settings"]);
});

test("GET returns sensible defaults for a member and requires membership", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const state = await call(DB, "GET", ctx.base, { browserId: ctx.byName.Priya.browserId });
	assert.equal(state.status, 200, state.text);
	assert.equal(state.headers.get("cache-control"), "no-store");
	assert.deepEqual(state.data.state, {
		settings: { spendLimitPence: null, exchangeDate: null, notes: null, status: "open", drawnAt: null, drawCount: 0, lastDrawnAt: null },
		participants: [],
		me: { participating: false, wishlist: null },
		myMatch: null,
		drawBroken: false,
		exclusions: [],
		progress: null,
		offAppMemberIds: [],
	});

	assert.equal((await call(DB, "GET", ctx.base, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "GET", ctx.base)).status, 403);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/santa`, { browserId: organiserBrowser })).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/not-a-uuid/santa", { browserId: organiserBrowser })).status, 400);

	// The organiser token alone (another device, not joined) is enough to view, and sees exclusions.
	const adminOnly = await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken });
	assert.equal(adminOnly.status, 200);
	assert.deepEqual(adminOnly.data.state.exclusions, []);
});

test("members join and leave themselves; the organiser can add and remove anyone", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const priya = ctx.byName.Priya;

	const joined = await call(DB, "POST", `${ctx.base}/participants`, { browserId: priya.browserId });
	assert.equal(joined.status, 201);
	assert.equal(joined.data.state.me.participating, true);
	assert.deepEqual(joined.data.state.participants.map((p) => p.name), ["Priya"]);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { browserId: priya.browserId, body: {} })).status, 200, "idempotent");

	// A guest cannot add someone else.
	const sneaky = await call(DB, "POST", `${ctx.base}/participants`, { browserId: priya.browserId, body: { memberId: ctx.byName.Sam.id } });
	assert.equal(sneaky.status, 403);
	// But may name themselves explicitly.
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { browserId: priya.browserId, body: { memberId: priya.id } })).status, 200);

	const added = await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { memberId: ctx.byName.Sam.id } });
	assert.equal(added.status, 201, added.text);
	assert.deepEqual(added.data.state.participants.map((p) => p.name), ["Priya", "Sam"]);

	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { memberId: "nope" } })).status, 400);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { memberId: missingParty } })).status, 404);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { extra: 1 } })).status, 400);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken })).status, 403, "admin without membership must name someone");
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { browserId: strangerBrowser })).status, 403);

	// Guests removing others: forbidden. Leaving yourself: fine.
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/${ctx.byName.Sam.id}`, { browserId: priya.browserId })).status, 403);
	const left = await call(DB, "DELETE", `${ctx.base}/participants/${priya.id}`, { browserId: priya.browserId });
	assert.equal(left.status, 200);
	assert.equal(left.data.state.me.participating, false);
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/${priya.id}`, { browserId: priya.browserId })).status, 404);
	const removed = await call(DB, "DELETE", `${ctx.base}/participants/${ctx.byName.Sam.id}`, { adminToken: ctx.adminToken });
	assert.equal(removed.status, 200);
	assert.deepEqual(removed.data.state.participants, []);
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/bad`, { adminToken: ctx.adminToken })).status, 400);
});

test("members added by the organiser without a device cannot be entered", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const offlineId = "55555555-5555-4555-8555-555555555555";
	DB.sqlite.prepare("INSERT INTO party_members (id, party_id, browser_id, name, created_at) VALUES (?, ?, NULL, 'Offline Owen', 1)")
		.run(offlineId, ctx.party.id);
	const response = await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { memberId: offlineId } });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /Offline Owen/);
	// The state tells the client who isn't on the app, so it never offers them.
	const state = await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken });
	assert.deepEqual(state.data.state.offAppMemberIds, [offlineId]);
});

test("wishlists are validated, private to the santa, and editable after the draw", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const priya = ctx.byName.Priya;
	assert.equal((await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: { wishlist: "Books" } })).status, 403, "join first");
	await joinAll(DB, ctx);

	for (const body of [{}, { wishlist: 5 }, { wishlist: "x".repeat(1001) }, { wishlist: "bad\u0000" }, { wishlist: "ok", extra: 1 }]) {
		const response = await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body });
		assert.equal(response.status, 400, JSON.stringify(body));
		assert.equal(typeof response.data.error, "string");
	}
	const saved = await call(DB, "PUT", `${ctx.base}/wishlist`, {
		browserId: priya.browserId, body: { wishlist: "  Size M jumper\nAnything with cats. A hard no on novelty socks.  " },
	});
	assert.equal(saved.status, 200);
	assert.equal(saved.data.state.me.wishlist, "Size M jumper\nAnything with cats. A hard no on novelty socks.");
	assert.equal(saved.data.state.participants.find((p) => p.name === "Priya").hasWishlist, true);

	// Other members only see that a wishlist exists, never its text.
	const asSam = await call(DB, "GET", ctx.base, { browserId: ctx.byName.Sam.browserId });
	assert.ok(!asSam.text.includes("novelty socks"));
	const asAdmin = await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken });
	assert.ok(!asAdmin.text.includes("novelty socks"));

	const cleared = await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: { wishlist: "   " } });
	assert.equal(cleared.data.state.me.wishlist, null);

	// After the draw, Priya's santa sees her latest wishlist.
	assert.equal((await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken })).status, 200);
	await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: { wishlist: "Board games please" } });
	const santaRow = DB.sqlite.prepare("SELECT giver_member_id FROM santa_assignments WHERE receiver_member_id = ?").get(priya.id);
	const santa = ctx.people.find((person) => person.id === santaRow.giver_member_id);
	const revealed = await call(DB, "POST", `${ctx.base}/reveal`, { browserId: santa.browserId });
	assert.equal(revealed.status, 200, revealed.text);
	assert.deepEqual(
		{ ...revealed.data.state.myMatch, revealedAt: 0 },
		{ revealed: true, receiverId: priya.id, receiverName: "Priya", receiverWishlist: "Board games please", revealedAt: 0 },
	);
});

test("settings are organiser-only, validated and partially updatable", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const guest = { browserId: ctx.byName.Priya.browserId };
	assert.equal((await call(DB, "PUT", `${ctx.base}/settings`, { ...guest, body: { spendLimitPence: 1000 } })).status, 403);
	assert.equal((await call(DB, "PUT", `${ctx.base}/settings`, { browserId: organiserBrowser, body: { spendLimitPence: 1000 } })).status, 403, "membership is not admin");

	const invalid = [
		{}, { spendLimitPence: -1 }, { spendLimitPence: 10.5 }, { spendLimitPence: "1000" }, { spendLimitPence: 100_001 },
		{ exchangeDate: "2026-02-30" }, { exchangeDate: "18/12/2026" }, { notes: "n".repeat(501) }, { other: true },
	];
	for (const body of invalid) {
		const response = await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body });
		assert.equal(response.status, 400, JSON.stringify(body));
	}
	const saved = await call(DB, "PUT", `${ctx.base}/settings`, {
		adminToken: ctx.adminToken, body: { spendLimitPence: 1500, exchangeDate: "2026-12-18", notes: "Wrap it nicely!" },
	});
	assert.equal(saved.status, 200, saved.text);
	assert.deepEqual(saved.data.state.settings, {
		spendLimitPence: 1500, exchangeDate: "2026-12-18", notes: "Wrap it nicely!", status: "open", drawnAt: null, drawCount: 0, lastDrawnAt: null,
	});
	const partial = await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body: { notes: null } });
	assert.equal(partial.data.state.settings.spendLimitPence, 1500);
	assert.equal(partial.data.state.settings.notes, null);
	const cleared = await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body: { spendLimitPence: null, exchangeDate: "" } });
	assert.equal(cleared.data.state.settings.spendLimitPence, null);
	assert.equal(cleared.data.state.settings.exchangeDate, null);
});

test("exclusions are organiser-managed, symmetric, validated and visible to everyone", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const { Priya, Sam } = ctx.byName;
	const url = `${ctx.base}/exclusions`;
	assert.equal((await call(DB, "POST", url, { browserId: Priya.browserId, body: { memberA: Priya.id, memberB: Sam.id } })).status, 403);
	for (const body of [
		{ memberA: Priya.id }, { memberA: Priya.id, memberB: Priya.id }, { memberA: "x", memberB: Sam.id }, { memberA: Priya.id, memberB: Sam.id, c: 1 },
	]) {
		assert.equal((await call(DB, "POST", url, { adminToken: ctx.adminToken, body })).status, 400, JSON.stringify(body));
	}
	assert.equal((await call(DB, "POST", url, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: missingParty } })).status, 404);

	const created = await call(DB, "POST", url, { adminToken: ctx.adminToken, body: { memberA: Sam.id, memberB: Priya.id } });
	assert.equal(created.status, 201, created.text);
	const [low, high] = [Priya.id, Sam.id].sort();
	assert.deepEqual(created.data.state.exclusions, [{ memberA: low, memberB: high }]);
	// Same pair in the other order is the same exclusion.
	const again = await call(DB, "POST", url, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: Sam.id } });
	assert.equal(again.status, 200);
	assert.equal(again.data.state.exclusions.length, 1);

	// Everyone can see the "keep apart" rules, so the organiser can't quietly steer the draw.
	const guestView = await call(DB, "GET", ctx.base, { browserId: Priya.browserId });
	assert.deepEqual(guestView.data.state.exclusions, [{ memberA: low, memberB: high }]);

	assert.equal((await call(DB, "DELETE", `${url}/${Sam.id}/${Priya.id}`, { browserId: Priya.browserId })).status, 403);
	assert.equal((await call(DB, "DELETE", `${url}/${Sam.id}/${Priya.id}`, { adminToken: ctx.adminToken })).status, 200);
	assert.equal((await call(DB, "DELETE", `${url}/${Sam.id}/${Priya.id}`, { adminToken: ctx.adminToken })).status, 404);
	assert.equal((await call(DB, "DELETE", `${url}/bad/${Priya.id}`, { adminToken: ctx.adminToken })).status, 400);
});

test("exclusions are capped per party", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	const insert = DB.sqlite.prepare("INSERT INTO party_members (id, party_id, browser_id, name, created_at) VALUES (?, ?, NULL, ?, 1)");
	const ids = [];
	for (let index = 0; index < 21; index++) {
		const id = `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`;
		insert.run(id, ctx.party.id, `Extra ${index}`);
		ids.push(id);
	}
	const add = DB.sqlite.prepare("INSERT INTO santa_exclusions (party_id, member_a, member_b, created_at) VALUES (?, ?, ?, 1)");
	let count = 0;
	for (let i = 0; i < ids.length && count < 200; i++) {
		for (let j = i + 1; j < ids.length && count < 200; j++, count++) add.run(ctx.party.id, ids[i], ids[j]);
	}
	const response = await call(DB, "POST", `${ctx.base}/exclusions`, {
		adminToken: ctx.adminToken, body: { memberA: ctx.byName.Priya.id, memberB: ctx.byName.Sam.id },
	});
	assert.equal(response.status, 409);
	assert.match(response.data.error, /at most 200/);
});

test("drawing gives everyone exactly one valid match and keeps the pairs private", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma", "Vic"]);
	await joinAll(DB, ctx);
	const { Priya, Sam, Tom, Uma } = ctx.byName;
	await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: Sam.id } });
	await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Tom.id, memberB: Uma.id } });

	assert.equal((await call(DB, "POST", `${ctx.base}/draw`, { browserId: Priya.browserId })).status, 403);
	const drawn = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken, browserId: organiserBrowser });
	assert.equal(drawn.status, 200, drawn.text);
	const adminState = drawn.data.state;
	assert.equal(adminState.settings.status, "drawn");
	assert.equal(typeof adminState.settings.drawnAt, "number");
	assert.deepEqual(adminState.myMatch, { revealed: false }, "the organiser's own match stays wrapped");
	assert.deepEqual(adminState.progress, {
		revealedCount: 0, total: 6, notRevealed: ctx.people.map((person) => ({ memberId: person.id, name: person.name })),
	});

	const rows = assignmentRows(DB);
	assert.equal(rows.length, 6);
	const excluded = new Set([[Priya.id, Sam.id].sort().join(), [Tom.id, Uma.id].sort().join()]);
	for (const row of rows) {
		assert.notEqual(row.giver_member_id, row.receiver_member_id);
		assert.ok(!excluded.has([row.giver_member_id, row.receiver_member_id].sort().join()));
	}
	assert.equal(new Set(rows.map((row) => row.receiver_member_id)).size, 6);
	// Prefer a single chain: following the arrows visits everyone.
	const next = new Map(rows.map((row) => [row.giver_member_id, row.receiver_member_id]));
	let current = rows[0].giver_member_id;
	for (let step = 1; step < 6; step++) {
		current = next.get(current);
		assert.notEqual(current, rows[0].giver_member_id);
	}

	// The organiser's responses never contain anyone else's receiver.
	const adminView = await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken });
	for (const row of rows) {
		if (row.giver_member_id === ctx.byName.Olivia.id) continue;
		const text = adminView.text;
		assert.ok(!text.includes(`"receiverId":"${row.receiver_member_id}"`));
	}
	assert.ok(!adminView.text.includes("receiverName"));

	// Each member reveals only their own match, and repeated reveals keep the first timestamp.
	for (const person of ctx.people) {
		const before = await call(DB, "GET", ctx.base, { browserId: person.browserId });
		assert.deepEqual(before.data.state.myMatch, { revealed: false });
		const revealed = await call(DB, "POST", `${ctx.base}/reveal`, { browserId: person.browserId });
		assert.equal(revealed.status, 200);
		const match = revealed.data.state.myMatch;
		assert.equal(match.revealed, true);
		assert.equal(match.receiverId, next.get(person.id));
		assert.equal(match.receiverName, ctx.people.find((p) => p.id === match.receiverId).name);
		assert.equal(revealed.data.state.progress, null, "progress is organiser-only");
		const others = rows.filter((row) => row.giver_member_id !== person.id).map((row) => row.receiver_member_id);
		for (const other of others) {
			if (other !== match.receiverId) assert.ok(!revealed.text.includes(`"receiverId":"${other}"`));
		}
		const again = await call(DB, "POST", `${ctx.base}/reveal`, { browserId: person.browserId });
		assert.equal(again.data.state.myMatch.revealedAt, match.revealedAt);
	}
	const finalAdmin = await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken });
	assert.deepEqual(finalAdmin.data.state.progress, { revealedCount: 6, total: 6, notRevealed: [] });
});

test("the organiser sees who has opened their match, not who drew whom", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	await joinAll(DB, ctx);
	await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Priya.browserId });
	const state = (await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken, browserId: organiserBrowser })).data.state;
	assert.equal(state.progress.revealedCount, 1);
	assert.equal(state.progress.total, 4);
	assert.deepEqual(state.progress.notRevealed.map((p) => p.name), ["Olivia", "Sam", "Tom"]);
	const guest = (await call(DB, "GET", ctx.base, { browserId: ctx.byName.Sam.browserId })).data.state;
	assert.equal(guest.progress, null);
});

test("drawing needs four people and refuses exclusions that would narrow anyone's options", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	const { Olivia, Priya, Sam, Tom, Uma } = ctx.byName;
	for (const person of [Priya, Sam, Tom]) await call(DB, "POST", `${ctx.base}/participants`, { browserId: person.browserId });
	const tooFew = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(tooFew.status, 409);
	assert.match(tooFew.data.error, /at least 4 people/);

	// With 4 participants each has exactly 3 options, so any exclusion between them is refused.
	await call(DB, "POST", `${ctx.base}/participants`, { browserId: Olivia.browserId });
	const squeezeFour = await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: Sam.id } });
	assert.equal(squeezeFour.status, 409);
	assert.match(squeezeFour.data.error, /at least 3 people they could draw\. Priya and Sam would have too few|at least 3 people they could draw\. Sam and Priya would have too few/);
	// A pair involving someone not taking part (yet) is fine…
	assert.equal((await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: Uma.id } })).status, 201);
	// …and with 5 people, one exclusion each is fine, but a second for Priya is not.
	await call(DB, "POST", `${ctx.base}/participants`, { browserId: Uma.browserId });
	const ok = await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Sam.id, memberB: Tom.id } });
	assert.equal(ok.status, 201, ok.text);
	const second = await call(DB, "POST", `${ctx.base}/exclusions`, { adminToken: ctx.adminToken, body: { memberA: Priya.id, memberB: Tom.id } });
	assert.equal(second.status, 409);
	assert.match(second.data.error, /Priya and Tom would have too few|Tom and Priya would have too few/);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM santa_exclusions").get().n, 2);

	// The rule is re-checked at draw time, because participants change after exclusions are set.
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/${Olivia.id}`, { browserId: Olivia.browserId })).status, 200);
	const squeezedAtDraw = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(squeezedAtDraw.status, 409);
	assert.match(squeezedAtDraw.data.error, /To keep matches secret/);
	assert.equal(assignmentRows(DB).length, 0);
	assert.equal(DB.sqlite.prepare("SELECT status FROM santa_settings").get()?.status ?? "open", "open");
});

test("after drawing, joining, leaving and exclusions are locked until reset; settings stay editable", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	for (const person of ctx.people.slice(0, 4)) await call(DB, "POST", `${ctx.base}/participants`, { browserId: person.browserId });
	await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body: { spendLimitPence: 2000 } });
	assert.equal((await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken })).status, 200);
	assert.equal((await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken })).status, 409, "no double draw");

	const uma = ctx.byName.Uma;
	const lateJoin = await call(DB, "POST", `${ctx.base}/participants`, { browserId: uma.browserId });
	assert.equal(lateJoin.status, 409);
	assert.match(lateJoin.data.error, /reset the draw/);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { adminToken: ctx.adminToken, body: { memberId: uma.id } })).status, 409);
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/${ctx.byName.Priya.id}`, { browserId: ctx.byName.Priya.browserId })).status, 409);
	assert.equal((await call(DB, "DELETE", `${ctx.base}/participants/${ctx.byName.Priya.id}`, { adminToken: ctx.adminToken })).status, 409);
	assert.equal((await call(DB, "POST", `${ctx.base}/exclusions`, {
		adminToken: ctx.adminToken, body: { memberA: ctx.byName.Priya.id, memberB: ctx.byName.Sam.id },
	})).status, 409);
	const settings = await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body: { exchangeDate: "2026-12-19" } });
	assert.equal(settings.status, 200);
	assert.equal(settings.data.state.settings.status, "drawn");
	assert.equal(settings.data.state.settings.spendLimitPence, 2000);

	// Non-participants can't reveal; reset is organiser-only.
	assert.equal((await call(DB, "POST", `${ctx.base}/reveal`, { browserId: uma.browserId })).status, 403);
	assert.equal((await call(DB, "POST", `${ctx.base}/reset`, { browserId: ctx.byName.Priya.browserId })).status, 403);
	await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Priya.browserId });

	const reset = await call(DB, "POST", `${ctx.base}/reset`, { adminToken: ctx.adminToken });
	assert.equal(reset.status, 200);
	assert.equal(reset.data.state.settings.status, "open");
	assert.equal(reset.data.state.settings.drawnAt, null);
	assert.equal(reset.data.state.settings.spendLimitPence, 2000);
	assert.equal(assignmentRows(DB).length, 0);
	assert.equal((await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Priya.browserId })).status, 409);

	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { browserId: uma.browserId })).status, 201);
	const redraw = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(redraw.status, 200);
	assert.equal(assignmentRows(DB).length, 5);
	assert.ok(assignmentRows(DB).every((row) => row.revealed_at === null), "a redraw starts everyone wrapped again");
});

test("reveal requires a draw and membership", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	await joinAll(DB, ctx);
	const early = await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Priya.browserId });
	assert.equal(early.status, 409);
	assert.match(early.data.error, /haven’t been drawn/);
	await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal((await call(DB, "POST", `${ctx.base}/reveal`, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "POST", `${ctx.base}/reveal`, { adminToken: ctx.adminToken })).status, 403, "organiser token without membership");
});

test("members in a draw can't be deleted (that would reveal their Santa), but deleting the party still works", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	await joinAll(DB, ctx);
	await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	const leaver = ctx.byName.Tom;
	const removal = await call(DB, "DELETE", `/api/parties/${ctx.party.id}/members/${leaver.id}`, { adminToken: ctx.adminToken });
	assert.notEqual(removal.status, 200);
	assert.ok(DB.sqlite.prepare("SELECT 1 FROM party_members WHERE id = ?").get(leaver.id), "member row still present");
	assert.equal(assignmentRows(DB).length, 5);
	const admin = (await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken })).data.state;
	assert.equal(admin.drawBroken, false);
	assert.equal(admin.progress.notRevealed.length, 5);

	// After a reset the member can leave normally.
	await call(DB, "POST", `${ctx.base}/reset`, { adminToken: ctx.adminToken });
	assert.equal((await call(DB, "DELETE", `/api/parties/${ctx.party.id}/members/${leaver.id}`, { adminToken: ctx.adminToken })).status, 200);

	// Deleting a whole party with a live draw cascades everything (NO ACTION is checked at statement end).
	assert.equal((await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken })).status, 200);
	assert.equal(assignmentRows(DB).length, 4);
	DB.sqlite.prepare("DELETE FROM parties WHERE id = ?").run(ctx.party.id);
	for (const table of ["santa_assignments", "santa_participants", "santa_settings", "santa_exclusions", "party_members"]) {
		assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
	}
});

test("a broken draw shows no per-person progress (it could leak a pair)", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	await joinAll(DB, ctx);
	await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Priya.browserId });
	// Simulate corruption: one assignment row disappears.
	DB.sqlite.prepare("DELETE FROM santa_assignments WHERE giver_member_id = ?").run(ctx.byName.Sam.id);
	const admin = (await call(DB, "GET", ctx.base, { adminToken: ctx.adminToken })).data.state;
	assert.equal(admin.drawBroken, true);
	assert.equal(admin.progress.notRevealed, null);
	assert.equal(admin.progress.revealedCount, 1);
	const sam = (await call(DB, "GET", ctx.base, { browserId: ctx.byName.Sam.browserId })).data.state;
	assert.equal(sam.myMatch, null);
	const reveal = await call(DB, "POST", `${ctx.base}/reveal`, { browserId: ctx.byName.Sam.browserId });
	assert.equal(reveal.status, 409);
	await call(DB, "POST", `${ctx.base}/reset`, { adminToken: ctx.adminToken });
	const redraw = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(redraw.status, 200);
	assert.equal(redraw.data.state.drawBroken, false);
});

test("another party's Secret Santa is never visible or editable", async () => {
	const DB = createTestD1();
	const first = await setup(DB);
	await joinAll(DB, first);
	await call(DB, "PUT", `${first.base}/wishlist`, { browserId: first.byName.Priya.browserId, body: { wishlist: "Secret socks" } });

	const second = await call(DB, "POST", "/api/parties", { browserId: strangerBrowser, body: { name: "Other Do", organiserName: "Zed" } });
	const otherBase = `/api/parties/${second.data.party.id}/santa`;
	const otherState = await call(DB, "GET", otherBase, { browserId: strangerBrowser });
	assert.deepEqual(otherState.data.state.participants, []);
	assert.ok(!otherState.text.includes("Priya"));

	// First party's admin token does not work on the second party.
	assert.equal((await call(DB, "POST", `${otherBase}/draw`, { adminToken: first.adminToken })).status, 403);
	// Second party's admin cannot add the first party's members.
	const crossAdd = await call(DB, "POST", `${otherBase}/participants`, {
		adminToken: second.data.adminToken, body: { memberId: first.byName.Priya.id },
	});
	assert.equal(crossAdd.status, 404);
	const crossExclude = await call(DB, "POST", `${otherBase}/exclusions`, {
		adminToken: second.data.adminToken, body: { memberA: first.byName.Priya.id, memberB: first.byName.Sam.id },
	});
	assert.equal(crossExclude.status, 404);
});

test("bodies are validated: malformed JSON and oversized payloads", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	await joinAll(DB, ctx);
	const priya = ctx.byName.Priya;
	assert.equal((await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: "{oops" })).status, 400);
	assert.equal((await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: [] })).status, 400);
	assert.equal((await call(DB, "PUT", `${ctx.base}/wishlist`, { browserId: priya.browserId, body: { wishlist: "x".repeat(9000) } })).status, 413);
	assert.equal((await call(DB, "POST", `${ctx.base}/participants`, { browserId: priya.browserId, body: "[1]" })).status, 400);
	assert.equal((await call(DB, "PUT", `${ctx.base}/settings`, { adminToken: ctx.adminToken, body: "nope" })).status, 400);
});

test("a draw is rejected if someone joins while names are being drawn", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	for (const person of ctx.people.slice(0, 4)) await call(DB, "POST", `${ctx.base}/participants`, { browserId: person.browserId });
	const originalBatch = DB.batch.bind(DB);
	DB.batch = async (statements) => {
		DB.sqlite.prepare("INSERT INTO santa_participants (party_id, member_id, wishlist, joined_at) VALUES (?, ?, NULL, ?)")
			.run(ctx.party.id, ctx.byName.Uma.id, Date.now());
		DB.batch = originalBatch;
		return originalBatch(statements);
	};
	const response = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /joined or left/);
	assert.equal(assignmentRows(DB).length, 0);
	assert.equal(DB.sqlite.prepare("SELECT status FROM santa_settings").get().status, "open");

	const retry = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(retry.status, 200);
	assert.equal(assignmentRows(DB).length, 5);
});

test("a draw is rejected if the exclusions change while names are being drawn", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	await joinAll(DB, ctx);
	const originalBatch = DB.batch.bind(DB);
	DB.batch = async (statements) => {
		DB.sqlite.prepare("INSERT INTO santa_exclusions (party_id, member_a, member_b, created_at) VALUES (?, ?, ?, 1)")
			.run(ctx.party.id, ...[ctx.byName.Priya.id, ctx.byName.Sam.id].sort());
		DB.batch = originalBatch;
		return originalBatch(statements);
	};
	const response = await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /pairs changed/);
	assert.equal(assignmentRows(DB).length, 0);
	assert.equal(DB.sqlite.prepare("SELECT status FROM santa_settings").get().status, "open");
});

test("concurrent draws: exactly one wins and the winner's assignments survive", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB, ["Priya", "Sam", "Tom", "Uma"]);
	await joinAll(DB, ctx);
	// Force both requests past their "is it open?" check before either batch runs.
	const originalBatch = DB.batch.bind(DB);
	let waiting = [];
	DB.batch = (statements) => new Promise((resolve, reject) => {
		waiting.push(() => originalBatch(statements).then(resolve, reject));
		if (waiting.length === 2) {
			const run = waiting;
			waiting = [];
			DB.batch = originalBatch;
			run[0]().then(() => run[1]());
		}
	});
	const results = await Promise.all([
		call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken }),
		call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken }),
	]);
	assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
	const settings = DB.sqlite.prepare("SELECT status, draw_count FROM santa_settings").get();
	assert.equal(settings.status, "drawn");
	assert.equal(settings.draw_count, 1);
	assert.equal(assignmentRows(DB).length, 5, "the losing draw neither deleted nor added assignments");
});

test("everyone can see how many times names were drawn", async () => {
	const DB = createTestD1();
	const ctx = await setup(DB);
	await joinAll(DB, ctx);
	for (let round = 0; round < 3; round++) {
		await call(DB, "POST", `${ctx.base}/draw`, { adminToken: ctx.adminToken });
		if (round < 2) await call(DB, "POST", `${ctx.base}/reset`, { adminToken: ctx.adminToken });
	}
	const guest = (await call(DB, "GET", ctx.base, { browserId: ctx.byName.Priya.browserId })).data.state;
	assert.equal(guest.settings.drawCount, 3);
	assert.equal(typeof guest.settings.lastDrawnAt, "number");
	await call(DB, "POST", `${ctx.base}/reset`, { adminToken: ctx.adminToken });
	const afterReset = (await call(DB, "GET", ctx.base, { browserId: ctx.byName.Priya.browserId })).data.state;
	assert.equal(afterReset.settings.drawCount, 3);
	assert.equal(afterReset.settings.lastDrawnAt, guest.settings.lastDrawnAt, "last draw time survives a reset");
	assert.equal(afterReset.settings.drawnAt, null);
});
