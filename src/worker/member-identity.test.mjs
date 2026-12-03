// Member identity hardening (migration 0012): claimable rows, multi-device members, removal blockers.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import app from "./index.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const organiserPhone = "12121212-1212-4121-8121-121212121212";
const priyaBrowser = "22222222-2222-4222-8222-222222222222";
const strangerBrowser = "33333333-3333-4333-8333-333333333333";
const browserFor = (index) => `5555555${index}-5555-4555-8555-555555555555`;

async function call(DB, method, path, { body, browserId, adminToken } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(browserId ? { "X-Browser-Id": browserId } : {}),
			...(adminToken ? { "X-Party-Admin": adminToken } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	}, { DB });
	const text = await response.text();
	const isJson = (response.headers.get("content-type") ?? "").includes("json");
	return { status: response.status, text, data: isJson && text ? JSON.parse(text) : undefined };
}

/** Olivia (organiser) + Sam, Tom, Uma who joined themselves + Priya, added by the organiser. */
async function setup() {
	const DB = createTestD1();
	const created = await call(DB, "POST", "/api/parties", { browserId: organiserBrowser, body: { name: "Acme Do", organiserName: "Olivia" } });
	assert.equal(created.status, 201, created.text);
	const { party, adminToken, member: olivia } = created.data;
	const partyPath = `/api/parties/${party.id}`;
	const people = { Olivia: { ...olivia, browserId: organiserBrowser } };
	for (const [index, name] of ["Sam", "Tom", "Uma"].entries()) {
		const joined = await call(DB, "POST", `${partyPath}/members`, { browserId: browserFor(index), body: { name } });
		assert.equal(joined.status, 201, joined.text);
		people[name] = { ...joined.data.member, browserId: browserFor(index) };
	}
	const added = await call(DB, "POST", `${partyPath}/guests`, { adminToken, body: { name: "Priya", rsvp: "yes", accessibilityNotes: "Organiser note" } });
	assert.equal(added.status, 201, added.text);
	people.Priya = { id: added.data.guest.id, name: "Priya", browserId: priyaBrowser };
	return { DB, party, adminToken, partyPath, people, santa: `${partyPath}/santa`, guests: `${partyPath}/guests` };
}

const unclaimedNames = async (ctx) => (await call(ctx.DB, "GET", `${ctx.guests}/unclaimed`)).data.guests.map((guest) => guest.name);

async function drawSanta(ctx) {
	for (const person of Object.values(ctx.people)) {
		const joined = await call(ctx.DB, "POST", `${ctx.santa}/participants`, { browserId: person.browserId });
		assert.equal(joined.status, 201, joined.text);
	}
	const drawn = await call(ctx.DB, "POST", `${ctx.santa}/draw`, { adminToken: ctx.adminToken });
	assert.equal(drawn.status, 200, drawn.text);
}

test("QA attack: claim → reveal → leave → a stranger can't claim the row or see the match", async () => {
	const ctx = await setup();
	const { DB, people: { Priya } } = ctx;
	assert.deepEqual(await unclaimedNames(ctx), ["Priya"]);
	assert.equal((await call(DB, "POST", `${ctx.guests}/${Priya.id}/claim`, { browserId: priyaBrowser })).status, 200);
	assert.deepEqual(await unclaimedNames(ctx), [], "claimed rows are never listed");
	await call(DB, "PUT", `${ctx.guests}/me`, { browserId: priyaBrowser, body: { dietaryNotes: "Priya's own secret" } });

	await drawSanta(ctx);
	const reveal = await call(DB, "POST", `${ctx.santa}/reveal`, { browserId: priyaBrowser });
	assert.equal(reveal.status, 200, reveal.text);
	assert.equal(reveal.data.state.myMatch.revealed, true);
	assert.ok(reveal.data.state.myMatch.receiverName);

	// Leaving while in the drawn Secret Santa is refused, in the second person.
	const leave = await call(DB, "DELETE", `${ctx.partyPath}/members/${Priya.id}`, { browserId: priyaBrowser });
	assert.equal(leave.status, 409);
	assert.equal(leave.data.error, "You can’t leave yet: you’re in the drawn Secret Santa — ask the organiser to reset it.");
	assert.equal(DB.sqlite.prepare("SELECT browser_id FROM party_members WHERE id = ?").get(Priya.id).browser_id, priyaBrowser, "still linked");
	// The organiser can't unlink her either.
	const unlink = await call(DB, "POST", `${ctx.guests}/${Priya.id}/unlink`, { adminToken: ctx.adminToken, body: { reopen: true } });
	assert.equal(unlink.status, 409);
	assert.match(unlink.data.error, /^Priya is in the drawn Secret Santa.*Reset the draw first\.$/);

	// After a reset she may leave, but the row stays closed: nobody else can claim it.
	assert.equal((await call(DB, "POST", `${ctx.santa}/reset`, { adminToken: ctx.adminToken })).status, 200);
	assert.equal((await call(DB, "DELETE", `${ctx.partyPath}/members/${Priya.id}`, { browserId: priyaBrowser })).status, 200);
	assert.deepEqual(await unclaimedNames(ctx), []);
	const stolen = await call(DB, "POST", `${ctx.guests}/${Priya.id}/claim`, { browserId: strangerBrowser });
	assert.equal(stolen.status, 409);
	assert.equal((await call(DB, "GET", ctx.santa, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "POST", `${ctx.santa}/reveal`, { browserId: strangerBrowser })).status, 403);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM santa_participants WHERE member_id = ?").get(Priya.id).n, 0,
		"leaving takes her out of the (undrawn) Secret Santa");
	// Joining by her name is refused too (ask the organiser instead).
	const namesake = await call(DB, "POST", `${ctx.partyPath}/members`, { browserId: strangerBrowser, body: { name: "priya" } });
	assert.equal(namesake.status, 409);
	assert.match(namesake.data.error, /^Priya is already on the guest list — ask the organiser/);
});

test("only the organiser re-opens a row, which clears the notes the member wrote themselves", async () => {
	const ctx = await setup();
	const { DB, people: { Priya } } = ctx;
	await call(DB, "POST", `${ctx.guests}/${Priya.id}/claim`, { browserId: priyaBrowser });
	await call(DB, "PUT", `${ctx.guests}/me`, { browserId: priyaBrowser, body: { dietaryNotes: "Priya's own secret" } });
	await call(DB, "POST", `${ctx.santa}/participants`, { browserId: priyaBrowser });

	const reopened = await call(DB, "POST", `${ctx.guests}/${Priya.id}/unlink`, { adminToken: ctx.adminToken, body: { reopen: true } });
	assert.equal(reopened.status, 200, reopened.text);
	assert.equal(reopened.data.guest.dietaryNotes, null, "the member's own note is cleared");
	assert.equal(reopened.data.guest.accessibilityNotes, "Organiser note", "the organiser's note stays");
	assert.equal(reopened.data.guest.rsvp, "yes");
	assert.deepEqual(await unclaimedNames(ctx), ["Priya"]);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM santa_participants WHERE member_id = ?").get(Priya.id).n, 0);

	assert.equal((await call(DB, "POST", `${ctx.guests}/${Priya.id}/claim`, { browserId: strangerBrowser })).status, 200);
	const mine = (await call(DB, "GET", ctx.guests, { browserId: strangerBrowser })).data.guests.find((guest) => guest.isMe);
	assert.equal(mine.dietaryNotes, null);
	assert.equal(mine.accessibilityNotes, null);
});

test("removal messages name the specific blocker and use the right person", async () => {
	const ctx = await setup();
	const { DB, people: { Sam } } = ctx;
	await call(DB, "POST", `${ctx.guests}/${ctx.people.Priya.id}/claim`, { browserId: priyaBrowser });
	await drawSanta(ctx);
	const self = await call(DB, "DELETE", `${ctx.partyPath}/members/${Sam.id}`, { browserId: Sam.browserId });
	assert.equal(self.status, 409);
	assert.equal(self.data.error, "You can’t leave yet: you’re in the drawn Secret Santa — ask the organiser to reset it.");
	const byOrganiser = await call(DB, "DELETE", `${ctx.partyPath}/members/${Sam.id}`, { adminToken: ctx.adminToken });
	assert.equal(byOrganiser.data.error, "Sam can’t be removed yet: they’re in the drawn Secret Santa. Reset the draw first.");

	await call(DB, "POST", `${ctx.partyPath}/budget/payments`, {
		browserId: Sam.browserId, body: { fromMemberId: Sam.id, toMemberId: ctx.people.Tom.id, amountPence: 500 },
	});
	const both = await call(DB, "DELETE", `${ctx.partyPath}/members/${Sam.id}`, { browserId: Sam.browserId });
	assert.equal(both.data.error,
		"You can’t leave yet: you’re in the drawn Secret Santa and you have recorded settle-up payments — ask the organiser to reset the draw and delete those payments.");
});

test("the organiser links a second device to their own member instead of creating a duplicate", async () => {
	const ctx = await setup();
	const { DB, adminToken, partyPath, people: { Olivia, Sam } } = ctx;
	const devices = `${partyPath}/members/${Olivia.id}/devices`;

	const before = await call(DB, "GET", partyPath, { browserId: organiserPhone, adminToken });
	assert.equal(before.data.me, null);
	assert.equal((await call(DB, "POST", devices, { browserId: organiserPhone })).status, 403, "organiser only");
	assert.equal((await call(DB, "POST", devices, { adminToken })).status, 400, "needs a browser id");
	assert.equal((await call(DB, "POST", `${partyPath}/members/not-a-uuid/devices`, { adminToken, browserId: organiserPhone })).status, 400);
	const linked = await call(DB, "POST", devices, { adminToken, browserId: organiserPhone });
	assert.equal(linked.status, 201, linked.text);
	assert.equal((await call(DB, "POST", devices, { adminToken, browserId: organiserPhone })).status, 200, "idempotent");
	const other = await call(DB, "POST", `${partyPath}/members/${Sam.id}/devices`, { adminToken, browserId: organiserPhone });
	assert.equal(other.status, 409);

	const after = await call(DB, "GET", partyPath, { browserId: organiserPhone, adminToken });
	assert.deepEqual(after.data.me, { id: Olivia.id, name: "Olivia" });
	assert.equal(after.data.members.length, 5, "no duplicate Olivia");
	assert.ok(!after.text.includes(organiserPhone));

	// Joining / claiming from the linked device never creates a second member.
	const rename = await call(DB, "POST", `${partyPath}/members`, { browserId: organiserPhone, body: { name: "Olivia B" } });
	assert.equal(rename.status, 200);
	assert.equal(rename.data.member.id, Olivia.id);
	assert.equal((await call(DB, "POST", `${ctx.guests}/${ctx.people.Priya.id}/claim`, { browserId: organiserPhone })).status, 409);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM party_members").get().n, 5);

	// Every feature sees the same member on both devices.
	await call(DB, "POST", `${ctx.santa}/participants`, { browserId: organiserPhone });
	const santaOnLaptop = await call(DB, "GET", ctx.santa, { browserId: organiserBrowser });
	assert.equal(santaOnLaptop.data.state.me.participating, true);

	// The device row goes with the member.
	DB.sqlite.prepare("DELETE FROM santa_participants").run();
	assert.equal((await call(DB, "DELETE", `${partyPath}/members/${Olivia.id}`, { browserId: organiserPhone })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM member_devices").get().n, 0);
	assert.equal((await call(DB, "GET", partyPath, { browserId: organiserBrowser })).data.me, null);
});

test("a member linked only through a device counts as on the app; attaching a device-less row links it", async () => {
	const ctx = await setup();
	const { DB, adminToken, partyPath, people: { Priya } } = ctx;
	// The organiser attaches this device to the device-less Priya row: it becomes the row's own device.
	const linked = await call(DB, "POST", `${partyPath}/members/${Priya.id}/devices`, { adminToken, browserId: priyaBrowser });
	assert.equal(linked.status, 201, linked.text);
	assert.equal(DB.sqlite.prepare("SELECT browser_id, claimable FROM party_members WHERE id = ?").get(Priya.id).claimable, 0);
	assert.deepEqual(await unclaimedNames(ctx), []);

	// Simulate a member whose only link is a member_devices row.
	DB.sqlite.prepare("UPDATE party_members SET browser_id = NULL WHERE id = ?").run(Priya.id);
	DB.sqlite.prepare("INSERT INTO member_devices (member_id, party_id, browser_id, created_at) VALUES (?, ?, ?, 1)").run(Priya.id, ctx.party.id, priyaBrowser);
	const party = await call(DB, "GET", partyPath, { browserId: priyaBrowser });
	assert.equal(party.data.me.id, Priya.id);
	assert.equal(party.data.members.find((member) => member.id === Priya.id).onApp, true);
	const guest = (await call(DB, "GET", ctx.guests, { adminToken })).data.guests.find((row) => row.id === Priya.id);
	assert.equal(guest.onApp, true);
	assert.equal((await call(DB, "POST", `${ctx.santa}/participants`, { adminToken, body: { memberId: Priya.id } })).status, 201,
		"Secret Santa accepts members on the app through a linked device");
	assert.deepEqual(await unclaimedNames(ctx), []);
});

test("joining by name is refused while a claimable row has that name; guest-add 409 echoes the stored name", async () => {
	const ctx = await setup();
	const joined = await call(ctx.DB, "POST", `${ctx.partyPath}/members`, { browserId: strangerBrowser, body: { name: "PRIYA" } });
	assert.equal(joined.status, 409);
	assert.equal(joined.data.error, "Priya is already on the guest list — tap “I’m Priya” above (or use a different name).");
	const added = await call(ctx.DB, "POST", ctx.guests, { adminToken: ctx.adminToken, body: { name: "sam" } });
	assert.equal(added.status, 409);
	assert.equal(added.data.error, "Sam is already on the guest list.");
	// Joining with a name that matches someone already on the app is still allowed (two Sams can exist).
	assert.equal((await call(ctx.DB, "POST", `${ctx.partyPath}/members`, { browserId: strangerBrowser, body: { name: "Sam" } })).status, 201);
});

test("party venue votes count once per member across devices; standalone voting is per browser", async () => {
	const ctx = await setup();
	const { DB, adminToken, partyPath, people: { Olivia } } = ctx;
	await call(DB, "POST", `${partyPath}/members/${Olivia.id}/devices`, { adminToken, browserId: organiserPhone });
	const venue = (id) => ({ id, type: "node", lat: 53.96, lon: -1.08, category: "restaurant", distance: 100, tags: { name: id } });
	const snapshot = {
		location: { label: "York, UK", lat: 53.96, lon: -1.08 }, groupSize: 10, radiusKm: 5, types: ["food"],
		results: { activities: [], food: [venue("r-1"), venue("r-2")], drinks: [] },
	};
	const saved = await call(DB, "POST", "/api/searches", { browserId: organiserBrowser, body: { ...snapshot, partyId: ctx.party.id } });
	assert.equal(saved.status, 201, saved.text);
	const path = `/api/searches/${saved.data.id}`;
	for (const venueId of ["r-1", "r-2"]) await call(DB, "POST", `${path}/shortlist`, { body: { venueId, action: "add" } });
	await call(DB, "POST", `${path}/votes`, { body: { venueId: "r-1", category: "food", voterId: organiserBrowser, voted: true } });
	await call(DB, "POST", `${path}/votes`, { body: { venueId: "r-2", category: "food", voterId: organiserPhone, voted: true } });
	const view = await call(DB, "GET", `${path}?voterId=${organiserBrowser}`);
	const votes = Object.fromEntries(view.data.shortlist.map((item) => [item.venueId, item.votes.food]));
	assert.deepEqual(votes, { "r-1": 0, "r-2": 1 }, "the phone's vote replaced the laptop's");
	assert.deepEqual(view.data.shortlist.find((item) => item.venueId === "r-2").votedByMe, ["food"]);
	assert.deepEqual(DB.sqlite.prepare("SELECT voter_id FROM category_votes").all().map((row) => row.voter_id), [`member:${Olivia.id}`]);

	// Someone outside the party (standalone share link) still votes per browser.
	await call(DB, "POST", `${path}/votes`, { body: { venueId: "r-1", category: "food", voterId: strangerBrowser, voted: true } });
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM category_votes").get().n, 2);
});

test("migration 0012 closes device-less rows with signs of a past claim and moves party votes to members", () => {
	const DB = createTestD1({ migrate: false });
	const dir = new URL("../../migrations/", import.meta.url);
	const files = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
	const run = (file) => DB.sqlite.exec(readFileSync(new URL(file, dir), "utf8"));
	for (const file of files.filter((name) => name < "0012")) run(file);
	const sql = DB.sqlite;
	sql.prepare("INSERT INTO parties (id, name, admin_token_hash, created_at, updated_at) VALUES ('p', 'P', 'h', 1, 1)").run();
	const member = (id, browserId, extra = "") => sql.prepare(
		`INSERT INTO party_members (id, party_id, browser_id, name, created_at, added_by_organiser${extra ? ", dietary_notes, dietary_notes_by_organiser" : ""})
		VALUES (?, 'p', ?, ?, 1, 1${extra ? ", ?, ?" : ""})`,
	).run(id, browserId, id, ...(extra ? [extra, 0] : []));
	member("linked", "b-1");
	member("fresh", null);
	member("left-notes", null, "Member note");
	member("left-santa", null);
	sql.prepare("INSERT INTO santa_participants (party_id, member_id, joined_at) VALUES ('p', 'left-santa', 1)").run();
	sql.prepare("INSERT INTO searches (id, created_at, search_json, party_id) VALUES ('s', 1, '{}', 'p')").run();
	sql.prepare("INSERT INTO shortlist (search_id, venue_id, added_at) VALUES ('s', 'v', 1)").run();
	sql.prepare("INSERT INTO category_votes (search_id, category, venue_id, voter_id, created_at) VALUES ('s', 'food', 'v', 'b-1', 1), ('s', 'drinks', 'v', 'outsider', 1)").run();

	run(files.find((name) => name.startsWith("0012")));
	const claimable = Object.fromEntries(sql.prepare("SELECT id, claimable FROM party_members").all().map((row) => [row.id, row.claimable]));
	assert.deepEqual(claimable, { linked: 0, fresh: 1, "left-notes": 0, "left-santa": 0 });
	assert.deepEqual(sql.prepare("SELECT voter_id FROM category_votes ORDER BY category").all().map((row) => row.voter_id), ["outsider", "member:linked"]);
});
