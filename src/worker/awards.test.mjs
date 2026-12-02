import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { MAX_AWARD_CATEGORIES, STARTER_AWARDS } from "../shared/awards.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const aliceBrowser = "22222222-2222-4222-8222-222222222222";
const bobBrowser = "33333333-3333-4333-8333-333333333333";
const strangerBrowser = "55555555-5555-4555-8555-555555555555";
const missingParty = "44444444-4444-4444-8444-444444444444";
const missingId = "66666666-6666-4666-8666-666666666666";

async function call(DB, method, path, { body, browserId, adminToken } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(browserId ? { "X-Browser-Id": browserId } : {}),
			...(adminToken ? { "X-Party-Admin": adminToken } : {}),
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
	}, { DB });
	const text = await response.text();
	return { status: response.status, headers: response.headers, text, data: text ? JSON.parse(text) : undefined };
}

/** A party with the organiser (Olivia), Alice and Bob as members. */
async function setup(DB = createTestD1()) {
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser, body: { name: "Acme Do", organiserName: "Olivia" },
	});
	assert.equal(created.status, 201, created.text);
	const { party, adminToken, member: olivia } = created.data;
	const alice = (await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId: aliceBrowser, body: { name: "Alice" } })).data.member;
	const bob = (await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId: bobBrowser, body: { name: "Bob" } })).data.member;
	const base = `/api/parties/${party.id}/awards`;
	const as = (browserId, extra = {}) => (method, path, body) => call(DB, method, `${base}${path === "/" ? "" : path}`, { browserId, body, ...extra });
	return {
		DB, party, adminToken, olivia, alice, bob, base,
		organiser: as(organiserBrowser, { adminToken }),
		asAlice: as(aliceBrowser),
		asBob: as(bobBrowser),
		asStranger: as(strangerBrowser),
	};
}

async function addCategory(request, title, extra = {}) {
	const response = await request("POST", "/categories", { title, ...extra });
	assert.equal(response.status, 201, response.text);
	return response.data.awards.categories.find((category) => category.title === title.trim());
}

test("a fresh party starts in setup with no awards; reads are member-only and uncached", async () => {
	const { asAlice, asStranger, organiser, party } = await setup();
	const response = await asAlice("GET", "/");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("cache-control"), "no-store");
	assert.deepEqual(response.data, { awards: { phase: "setup", maxCategories: MAX_AWARD_CATEGORIES, categories: [] } });

	assert.equal((await asStranger("GET", "/")).status, 403);
	assert.equal((await call(createTestD1(), "GET", `/api/parties/${missingParty}/awards`, { browserId: aliceBrowser })).status, 404);
	assert.equal((await call(createTestD1(), "GET", "/api/parties/not-a-uuid/awards", { browserId: aliceBrowser })).status, 400);
	assert.equal((await organiser("GET", "/")).status, 200);
	assert.ok(party.id);
});

test("members add categories in setup; titles, descriptions and emoji are validated", async () => {
	const { asAlice, asBob, asStranger, alice } = await setup();
	const jumper = await addCategory(asAlice, "  Best Christmas jumper  ", { description: "Knitwear!", emoji: "🧶" });
	assert.deepEqual(jumper, {
		id: jumper.id, title: "Best Christmas jumper", description: "Knitwear!", emoji: "🧶", position: 0,
		createdByMemberId: alice.id, voterCount: 0, myVote: null, result: null,
	});
	const tea = await addCategory(asBob, "Tea-round hero");
	assert.equal(tea.emoji, "🏆", "default emoji");
	assert.equal(tea.description, null);
	assert.equal(tea.position, 1);

	const cases = [
		[{}, 400, /title is required/],
		[{ title: "   " }, 400, /title is required/],
		[{ title: "x".repeat(61) }, 400, /60 characters/],
		[{ title: "Bad\u0007" }, 400, /unsupported/],
		[{ title: 5 }, 400, /title is required/],
		[{ title: "Ok", description: "x".repeat(141) }, 400, /140 characters/],
		[{ title: "Ok", emoji: "abc" }, 400, /single emoji/],
		[{ title: "Ok", emoji: 7 }, 400, /single emoji/],
		[{ title: "Ok", extra: 1 }, 400, /Unknown field: extra/],
		[{ title: "best CHRISTMAS jumper" }, 409, /already an award/],
	];
	for (const [body, status, message] of cases) {
		const response = await asAlice("POST", "/categories", body);
		assert.equal(response.status, status, JSON.stringify(body));
		assert.match(response.data.error, message);
	}
	assert.equal((await asAlice("POST", "/categories", "{nope")).status, 400);
	assert.equal((await asStranger("POST", "/categories", { title: "Sneaky" })).status, 403);
});

test("the category cap is enforced", async () => {
	const { asAlice } = await setup();
	for (let index = 0; index < MAX_AWARD_CATEGORIES; index++) await addCategory(asAlice, `Award ${index}`);
	const response = await asAlice("POST", "/categories", { title: "One too many" });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /up to 15/);
});

test("the starter pack is organiser-only, skips duplicates and respects the cap", async () => {
	const { asAlice, organiser, DB } = await setup();
	await addCategory(asAlice, "Tea-round HERO");
	assert.equal((await asAlice("POST", "/starter-pack")).status, 403);

	const response = await organiser("POST", "/starter-pack");
	assert.equal(response.status, 201, response.text);
	const titles = response.data.awards.categories.map((category) => category.title);
	assert.equal(titles.length, STARTER_AWARDS.length);
	assert.equal(titles[0], "Tea-round HERO");
	assert.deepEqual(response.data.awards.categories.map((category) => category.position), titles.map((_, index) => index));

	const again = await organiser("POST", "/starter-pack");
	assert.equal(again.status, 409);
	assert.match(again.data.error, /already on the list/);

	DB.sqlite.exec("DELETE FROM award_categories");
	for (let index = 0; index < MAX_AWARD_CATEGORIES - 2; index++) await addCategory(asAlice, `Custom ${index}`);
	const partial = await organiser("POST", "/starter-pack");
	assert.equal(partial.status, 201);
	assert.equal(partial.data.awards.categories.length, MAX_AWARD_CATEGORIES);
	assert.equal((await organiser("POST", "/starter-pack")).status, 409);
});

test("the organiser or the suggester can edit and delete categories during setup only", async () => {
	const { asAlice, asBob, organiser } = await setup();
	const award = await addCategory(asAlice, "Office comedian");
	const other = await addCategory(asBob, "Snack legend");

	assert.equal((await asBob("PATCH", `/categories/${award.id}`, { title: "Hijacked" })).status, 403);
	assert.equal((await asBob("DELETE", `/categories/${award.id}`)).status, 403);

	const edited = await asAlice("PATCH", `/categories/${award.id}`, { title: "Funniest human", emoji: "😂", description: "" });
	assert.equal(edited.status, 200, edited.text);
	const updated = edited.data.awards.categories.find((category) => category.id === award.id);
	assert.deepEqual([updated.title, updated.emoji, updated.description], ["Funniest human", "😂", null]);
	assert.equal((await asAlice("PATCH", `/categories/${award.id}`, {})).status, 400);
	assert.equal((await asAlice("PATCH", `/categories/${award.id}`, { title: "snack LEGEND" })).status, 409);
	assert.equal((await asAlice("PATCH", `/categories/${award.id}`, { title: "FUNNIEST human" })).status, 200, "case change of own title");
	assert.equal((await organiser("PATCH", `/categories/${other.id}`, { emoji: "🍪" })).status, 200);

	assert.equal((await asAlice("DELETE", `/categories/${missingId}`)).status, 404);
	assert.equal((await asAlice("DELETE", "/categories/nope")).status, 400);
	assert.equal((await organiser("DELETE", `/categories/${other.id}`)).status, 200);

	await organiser("PUT", "/phase", { phase: "voting" });
	const locked = await asAlice("DELETE", `/categories/${award.id}`);
	assert.equal(locked.status, 409);
	assert.match(locked.data.error, /set up/);
	assert.equal((await asAlice("PATCH", `/categories/${award.id}`, { title: "Late" })).status, 409);
	assert.equal((await asAlice("POST", "/categories", { title: "Late" })).status, 409);

	const deleted = await asAlice("DELETE", `/categories/${award.id}`);
	assert.equal(deleted.status, 409);
});

test("phase changes are organiser-only and need at least one award", async () => {
	const { asAlice, organiser } = await setup();
	assert.equal((await asAlice("PUT", "/phase", { phase: "voting" })).status, 403);
	const empty = await organiser("PUT", "/phase", { phase: "voting" });
	assert.equal(empty.status, 409);
	assert.match(empty.data.error, /at least one award/);
	assert.equal((await organiser("PUT", "/phase", { phase: "finished" })).status, 400);
	assert.equal((await organiser("PUT", "/phase", { phase: "voting", extra: true })).status, 400);

	await addCategory(asAlice, "Best jumper");
	for (const phase of ["voting", "setup", "voting", "revealed"]) {
		const response = await organiser("PUT", "/phase", { phase });
		assert.equal(response.status, 200, response.text);
		assert.equal(response.data.awards.phase, phase);
	}
});

test("votes are secret during voting: only my vote and voter counts", async () => {
	const { asAlice, asBob, asStranger, organiser, olivia, alice, bob } = await setup();
	const jumper = await addCategory(asAlice, "Best jumper");
	const path = `/categories/${jumper.id}/vote`;

	const early = await asAlice("PUT", path, { nomineeId: bob.id });
	assert.equal(early.status, 409);
	assert.match(early.data.error, /not open/);

	await organiser("PUT", "/phase", { phase: "voting" });
	const self = await asAlice("PUT", path, { nomineeId: alice.id });
	assert.equal(self.status, 400);
	assert.match(self.data.error, /yourself/);
	assert.equal((await asAlice("PUT", path, { nomineeId: "nope" })).status, 400);
	assert.equal((await asAlice("PUT", path, {})).status, 400);
	assert.equal((await asAlice("PUT", path, { nomineeId: missingId })).status, 404);
	assert.equal((await asAlice("PUT", `/categories/${missingId}/vote`, { nomineeId: bob.id })).status, 404);
	assert.equal((await asStranger("PUT", path, { nomineeId: bob.id })).status, 403);

	const voted = await asAlice("PUT", path, { nomineeId: bob.id });
	assert.equal(voted.status, 200, voted.text);
	assert.deepEqual(
		[voted.data.awards.categories[0].myVote, voted.data.awards.categories[0].voterCount, voted.data.awards.categories[0].result],
		[bob.id, 1, null],
	);
	await asAlice("PUT", path, { nomineeId: olivia.id.toUpperCase() });
	await asBob("PUT", path, { nomineeId: olivia.id });

	const bobView = (await asBob("GET", "/")).data.awards.categories[0];
	assert.equal(bobView.myVote, olivia.id);
	assert.equal(bobView.voterCount, 2, "changing a vote does not double count");
	assert.equal(bobView.result, null);
	const organiserView = (await organiser("GET", "/")).data.awards.categories[0];
	assert.equal(organiserView.voterCount, 2);
	assert.equal(organiserView.myVote, null);
	assert.equal(organiserView.result, null, "not even the organiser sees tallies before the reveal");

	const withdrawn = await asBob("DELETE", path);
	assert.equal(withdrawn.status, 200);
	assert.equal(withdrawn.data.awards.categories[0].myVote, null);
	assert.equal(withdrawn.data.awards.categories[0].voterCount, 1);
});

test("revealing shows winners with counts (joint winners on ties) and never individual votes", async () => {
	const { DB, party, asAlice, asBob, organiser, olivia, alice, bob } = await setup();
	const jumper = await addCategory(asAlice, "Best jumper");
	const tea = await addCategory(asAlice, "Tea hero");
	const quiet = await addCategory(asAlice, "Quiet one");
	await organiser("PUT", "/phase", { phase: "voting" });

	await asAlice("PUT", `/categories/${jumper.id}/vote`, { nomineeId: bob.id });
	await organiser("PUT", `/categories/${jumper.id}/vote`, { nomineeId: bob.id });
	await asBob("PUT", `/categories/${jumper.id}/vote`, { nomineeId: alice.id });
	await asAlice("PUT", `/categories/${tea.id}/vote`, { nomineeId: olivia.id });
	await asBob("PUT", `/categories/${tea.id}/vote`, { nomineeId: alice.id });

	const revealed = await organiser("PUT", "/phase", { phase: "revealed" });
	assert.equal(revealed.status, 200);
	const byId = Object.fromEntries(revealed.data.awards.categories.map((category) => [category.id, category]));
	assert.deepEqual(byId[jumper.id].result, { totalVotes: 3, winners: [{ memberId: bob.id, name: "Bob", votes: 2 }] });
	assert.equal(byId[tea.id].result.totalVotes, 2);
	assert.deepEqual(byId[tea.id].result.winners.sort((a, b) => a.name.localeCompare(b.name)), [
		{ memberId: alice.id, name: "Alice", votes: 1 }, { memberId: olivia.id, name: "Olivia", votes: 1 },
	], "a tie gives joint winners");
	assert.deepEqual(byId[quiet.id].result, { totalVotes: 0, winners: [] });
	assert.doesNotMatch(revealed.text, /voter_member_id|voterMemberId|voters"/);

	const aliceView = (await asAlice("GET", "/")).data.awards.categories.find((category) => category.id === jumper.id);
	assert.equal(aliceView.myVote, bob.id, "only my own vote");
	assert.deepEqual(aliceView.result.winners.map((winner) => winner.name), ["Bob"]);

	assert.equal((await asAlice("PUT", `/categories/${jumper.id}/vote`, { nomineeId: olivia.id })).status, 409, "voting closed");

	// Results are frozen at the reveal: people leaving afterwards change nothing (and so reveal nothing).
	const before = (await asAlice("GET", "/")).data.awards.categories.map((category) => category.result);
	for (const [memberId, browserId] of [[bob.id, bobBrowser]]) {
		const left = await call(DB, "DELETE", `/api/parties/${party.id}/members/${memberId}`, { browserId });
		assert.equal(left.status, 200, left.text);
	}
	const after = (await asAlice("GET", "/")).data.awards.categories;
	assert.deepEqual(after.map((category) => category.result), before);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM award_results").get().n, 3);

	// If the snapshot write was ever interrupted, the next read freezes the missing results once.
	DB.sqlite.prepare("DELETE FROM award_results WHERE category_id = ?").run(quiet.id);
	const healed = (await asAlice("GET", "/")).data.awards.categories.find((category) => category.id === quiet.id);
	assert.deepEqual(healed.result, { totalVotes: 0, winners: [] });
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM award_results").get().n, 3);
});

test("revealing is final and going back to setup clears votes", async () => {
	const { DB, asAlice, asBob, organiser, bob, alice } = await setup();
	const award = await addCategory(asAlice, "Best jumper");
	assert.match((await organiser("PUT", "/phase", { phase: "revealed" })).data.error, /Open the voting/);

	await organiser("PUT", "/phase", { phase: "voting" });
	await asAlice("PUT", `/categories/${award.id}/vote`, { nomineeId: bob.id });
	await asBob("PUT", `/categories/${award.id}/vote`, { nomineeId: alice.id });
	const back = await organiser("PUT", "/phase", { phase: "setup" });
	assert.equal(back.status, 200, back.text);
	assert.equal(back.data.awards.categories[0].voterCount, 0);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM award_votes").get().n, 0, "votes cleared on back-to-setup");

	await organiser("PUT", "/phase", { phase: "voting" });
	const starter = await organiser("POST", "/starter-pack");
	assert.equal(starter.status, 409);
	assert.match(starter.data.error, /set up/);
	await asAlice("PUT", `/categories/${award.id}/vote`, { nomineeId: bob.id });
	assert.equal((await organiser("PUT", "/phase", { phase: "voting" })).status, 200, "same phase is a no-op");
	assert.equal((await organiser("PUT", "/phase", { phase: "revealed" })).status, 200);
	assert.equal((await organiser("PUT", "/phase", { phase: "revealed" })).status, 200, "same phase is a no-op");
	for (const phase of ["voting", "setup"]) {
		const response = await organiser("PUT", "/phase", { phase });
		assert.equal(response.status, 409, phase);
		assert.match(response.data.error, /final/);
	}
	assert.equal((await asAlice("GET", "/")).data.awards.categories[0].result.winners[0].name, "Bob");
});

test("titles are unique per party at the database level too", async () => {
	const { DB, asAlice, party } = await setup();
	await addCategory(asAlice, "Best jumper");
	assert.throws(() => DB.sqlite.prepare(`INSERT INTO award_categories (id, party_id, title, emoji, position, created_at)
		VALUES ('x', ?, 'BEST JUMPER', '🏆', 9, 1)`).run(party.id), /UNIQUE/);
});

test("the organiser can reorder awards for the reveal", async () => {
	const { asAlice, organiser } = await setup();
	const first = await addCategory(asAlice, "First");
	const second = await addCategory(asAlice, "Second");
	const third = await addCategory(asAlice, "Third");

	assert.equal((await asAlice("PUT", "/order", { categoryIds: [third.id, first.id, second.id] })).status, 403);
	const response = await organiser("PUT", "/order", { categoryIds: [third.id, first.id, second.id] });
	assert.equal(response.status, 200, response.text);
	assert.deepEqual(response.data.awards.categories.map((category) => category.title), ["Third", "First", "Second"]);

	assert.equal((await organiser("PUT", "/order", { categoryIds: [third.id, first.id] })).status, 409);
	assert.equal((await organiser("PUT", "/order", { categoryIds: [third.id, third.id, first.id] })).status, 400);
	assert.equal((await organiser("PUT", "/order", { categoryIds: "nope" })).status, 400);
	assert.equal((await organiser("PUT", "/order", { categoryIds: [third.id, first.id, missingId] })).status, 409);
});

test("other parties' awards are never visible or reachable", async () => {
	const DB = createTestD1();
	const first = await setup(DB);
	const award = await addCategory(first.asAlice, "Secret award");

	const secondParty = (await call(DB, "POST", "/api/parties", { browserId: strangerBrowser, body: { name: "Other Do", organiserName: "Sam" } })).data;
	const otherBase = `/api/parties/${secondParty.party.id}/awards`;
	const otherState = await call(DB, "GET", otherBase, { browserId: strangerBrowser });
	assert.deepEqual(otherState.data.awards.categories, []);

	const deleted = await call(DB, "DELETE", `${otherBase}/categories/${award.id}`, { browserId: strangerBrowser, adminToken: secondParty.adminToken });
	assert.equal(deleted.status, 404);
	await call(DB, "POST", `${otherBase}/categories`, { browserId: strangerBrowser, body: { title: "Theirs" } });
	await call(DB, "PUT", `${otherBase}/phase`, { browserId: strangerBrowser, adminToken: secondParty.adminToken, body: { phase: "voting" } });
	// Their organiser's admin token does not work on the first party.
	assert.equal((await call(DB, "PUT", `${first.base}/phase`, { adminToken: secondParty.adminToken, body: { phase: "voting" } })).status, 403);
	// A member of the other party cannot vote for someone from the first party.
	const theirAward = (await call(DB, "GET", otherBase, { browserId: strangerBrowser })).data.awards.categories[0];
	const crossVote = await call(DB, "PUT", `${otherBase}/categories/${theirAward.id}/vote`, { browserId: strangerBrowser, body: { nomineeId: first.bob.id } });
	assert.equal(crossVote.status, 404);
	assert.equal((await first.asAlice("GET", "/")).data.awards.phase, "setup");
});

test("deleting a party removes its awards", async () => {
	const { DB, asAlice, organiser, bob, party } = await setup();
	const award = await addCategory(asAlice, "Best jumper");
	await organiser("PUT", "/phase", { phase: "voting" });
	await asAlice("PUT", `/categories/${award.id}/vote`, { nomineeId: bob.id });
	DB.sqlite.prepare("DELETE FROM parties WHERE id = ?").run(party.id);
	for (const table of ["awards_state", "award_categories", "award_votes"]) {
		assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
	}
});
