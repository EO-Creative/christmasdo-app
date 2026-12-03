import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { MAX_PARTY_MEMBERS } from "./lib/parties.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const guestBrowser = "22222222-2222-4222-8222-222222222222";
const strangerBrowser = "33333333-3333-4333-8333-333333333333";
const otherBrowser = "55555555-5555-4555-8555-555555555555";
const missingParty = "44444444-4444-4444-8444-444444444444";
const missingMember = "66666666-6666-4666-8666-666666666666";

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
	const isJson = (response.headers.get("content-type") ?? "").includes("json");
	return { status: response.status, headers: response.headers, text, data: isJson && text ? JSON.parse(text) : undefined };
}

/** A party with the organiser (Olivia) and a joined guest (Gus). */
async function setup() {
	const DB = createTestD1();
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser, body: { name: "Acme Christmas Do", organiserName: "Olivia" },
	});
	assert.equal(created.status, 201);
	const joined = await call(DB, "POST", `/api/parties/${created.data.party.id}/members`, { browserId: guestBrowser, body: { name: "Gus" } });
	assert.equal(joined.status, 201);
	const partyId = created.data.party.id;
	return {
		DB, partyId, adminToken: created.data.adminToken, organiserId: created.data.member.id, gusId: joined.data.member.id,
		base: `/api/parties/${partyId}/guests`,
	};
}

test("migration 0006 adds RSVP columns with safe defaults and constraints", async () => {
	const { DB, gusId } = await setup();
	const row = DB.sqlite.prepare("SELECT rsvp, dietary, dietary_notes, accessibility_notes, plus_ones, rsvp_updated_at FROM party_members WHERE id = ?").get(gusId);
	assert.deepEqual({ ...row }, { rsvp: "pending", dietary: null, dietary_notes: null, accessibility_notes: null, plus_ones: 0, rsvp_updated_at: null });
	assert.throws(() => DB.sqlite.prepare("UPDATE party_members SET rsvp = 'attending' WHERE id = ?").run(gusId), /CHECK/);
	assert.throws(() => DB.sqlite.prepare("UPDATE party_members SET plus_ones = 4 WHERE id = ?").run(gusId), /CHECK/);
	assert.throws(() => DB.sqlite.prepare("UPDATE party_members SET dietary = 'Vegan; DROP' WHERE id = ?").run(gusId), /CHECK/);
	assert.throws(() => DB.sqlite.prepare("UPDATE party_members SET dietary_notes = ? WHERE id = ?").run("x".repeat(201), gusId), /CHECK/);
});

test("members update their own RSVP and see the summary", async () => {
	const { DB, base, gusId } = await setup();
	const updated = await call(DB, "PUT", `${base}/me`, {
		browserId: guestBrowser,
		body: { rsvp: "yes", plusOnes: 2, dietary: ["nut_allergy", "vegan", "vegan"], dietaryNotes: "  Severe peanut allergy ", accessibilityNotes: "Step-free access please" },
	});
	assert.equal(updated.status, 200, updated.text);
	assert.equal(updated.headers.get("cache-control"), "no-store");
	assert.deepEqual(updated.data.guest.dietary, ["vegan", "nut_allergy"]);
	assert.equal(updated.data.guest.dietaryNotes, "Severe peanut allergy");
	assert.equal(updated.data.guest.isMe, true);
	assert.equal(typeof updated.data.guest.rsvpUpdatedAt, "number");
	assert.equal(DB.sqlite.prepare("SELECT dietary FROM party_members WHERE id = ?").get(gusId).dietary, "vegan,nut_allergy");

	// Partial update keeps other fields; clearing notes with null / blank works.
	const partial = await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { plusOnes: 1, accessibilityNotes: "" } });
	assert.equal(partial.status, 200);
	assert.equal(partial.data.guest.rsvp, "yes");
	assert.equal(partial.data.guest.accessibilityNotes, null);
	assert.equal(partial.data.guest.dietaryNotes, "Severe peanut allergy");

	const list = await call(DB, "GET", base, { browserId: guestBrowser });
	assert.equal(list.status, 200);
	assert.equal(list.headers.get("cache-control"), "no-store");
	assert.deepEqual(list.data.summary.counts, { pending: 1, yes: 1, maybe: 0, no: 0 });
	assert.equal(list.data.summary.headcount, 2);
	assert.equal(list.data.summary.total, 2);
	assert.deepEqual(list.data.summary.dietary, { vegan: 1, nut_allergy: 1 });
	assert.equal(list.data.canSeeNotes, false);
	assert.equal(list.data.guests.length, 2);
	assert.ok(!list.text.includes("browser"), "browser ids are never returned");
	assert.ok(list.data.guests.every((guest) => guest.onApp));
});

test("RSVP updates are validated strictly", async () => {
	const { DB, base } = await setup();
	const invalid = [
		{ rsvp: "attending" }, { rsvp: "YES" }, { rsvp: null }, { plusOnes: 4 }, { plusOnes: -1 }, { plusOnes: 1.5 }, { plusOnes: "2" },
		{ dietary: "vegan" }, { dietary: ["vegan", "carnivore"] }, { dietary: [1] }, { dietary: new Array(10).fill("vegan") },
		{ dietaryNotes: "x".repeat(201) }, { dietaryNotes: 5 }, { accessibilityNotes: "bad\u0000" }, { name: "Renamed" }, { unknown: 1 }, {},
	];
	for (const body of invalid) {
		const response = await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body });
		assert.equal(response.status, 400, JSON.stringify(body));
		assert.equal(typeof response.data.error, "string");
	}
	assert.equal((await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: "{nope" })).status, 400);
	assert.equal((await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { dietaryNotes: "x".repeat(5000) } })).status, 413);
	const cleared = await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { dietary: [] } });
	assert.equal(cleared.status, 200);
	assert.deepEqual(cleared.data.guest.dietary, []);
});

test("non-members, strangers and unknown parties are rejected", async () => {
	const { DB, base } = await setup();
	assert.equal((await call(DB, "GET", base, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "GET", base)).status, 403);
	assert.equal((await call(DB, "PUT", `${base}/me`, { browserId: strangerBrowser, body: { rsvp: "yes" } })).status, 403);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/guests`, { browserId: guestBrowser })).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/not-a-uuid/guests", { browserId: guestBrowser })).status, 400);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/guests/unclaimed`)).status, 404);
	assert.equal((await call(DB, "GET", base, { browserId: "nope" })).status, 400);
});

test("private notes are visible only to the organiser and the guest themselves", async () => {
	const { DB, base, adminToken, gusId } = await setup();
	await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { rsvp: "maybe", dietary: ["halal"], dietaryNotes: "Shellfish allergy", accessibilityNotes: "Wheelchair user" } });
	await call(DB, "POST", `/api/parties/${base.split("/")[3]}/members`, { browserId: otherBrowser, body: { name: "Pat" } });

	const asOther = await call(DB, "GET", base, { browserId: otherBrowser });
	const gusForOther = asOther.data.guests.find((guest) => guest.id === gusId);
	assert.deepEqual(gusForOther.dietary, ["halal"]);
	assert.equal(gusForOther.rsvp, "maybe");
	assert.ok(!("dietaryNotes" in gusForOther) && !("accessibilityNotes" in gusForOther));
	assert.ok(!asOther.text.includes("Shellfish") && !asOther.text.includes("Wheelchair"));
	const patForPat = asOther.data.guests.find((guest) => guest.isMe);
	assert.equal(patForPat.name, "Pat");
	assert.ok("dietaryNotes" in patForPat);

	const asGus = await call(DB, "GET", base, { browserId: guestBrowser });
	assert.equal(asGus.data.guests.find((guest) => guest.id === gusId).dietaryNotes, "Shellfish allergy");

	// Organiser without membership on this device can still read everything.
	const asAdmin = await call(DB, "GET", base, { adminToken });
	assert.equal(asAdmin.status, 200);
	assert.equal(asAdmin.data.canSeeNotes, true);
	assert.equal(asAdmin.data.guests.find((guest) => guest.id === gusId).accessibilityNotes, "Wheelchair user");
	// A wrong admin token is just a member view.
	const wrongToken = await call(DB, "GET", base, { browserId: otherBrowser, adminToken: "x".repeat(43) });
	assert.equal(wrongToken.data.canSeeNotes, false);
});

test("the organiser adds, edits and validates guests; others cannot", async () => {
	const { DB, base, adminToken, gusId } = await setup();
	const added = await call(DB, "POST", base, { adminToken, body: { name: " Nan from Finance ", rsvp: "yes", plusOnes: 1, dietary: ["vegetarian"], dietaryNotes: "No mushrooms" } });
	assert.equal(added.status, 201, added.text);
	assert.equal(added.data.guest.name, "Nan from Finance");
	assert.equal(added.data.guest.onApp, false);
	assert.equal(added.data.guest.dietaryNotes, "No mushrooms");
	assert.equal(DB.sqlite.prepare("SELECT browser_id FROM party_members WHERE id = ?").get(added.data.guest.id).browser_id, null);

	const plain = await call(DB, "POST", base, { adminToken, body: { name: "Bob" } });
	assert.equal(plain.status, 201);
	assert.equal(plain.data.guest.rsvp, "pending");
	assert.equal(plain.data.guest.rsvpUpdatedAt, null);

	assert.equal((await call(DB, "POST", base, { adminToken, body: { name: "bob" } })).status, 409, "duplicate names are rejected");
	assert.equal((await call(DB, "POST", base, { adminToken, body: {} })).status, 400);
	assert.equal((await call(DB, "POST", base, { adminToken, body: { name: "x".repeat(61) } })).status, 400);
	assert.equal((await call(DB, "POST", base, { adminToken, body: { name: "Al", rsvp: "sure" } })).status, 400);
	assert.equal((await call(DB, "POST", base, { browserId: guestBrowser, body: { name: "Sneaky" } })).status, 403);

	const edited = await call(DB, "PUT", `${base}/${gusId}`, { adminToken, body: { rsvp: "no", name: "Gus (Sales)", accessibilityNotes: "Late arrival" } });
	assert.equal(edited.status, 200, edited.text);
	assert.equal(edited.data.guest.rsvp, "no");
	assert.equal(edited.data.guest.name, "Gus (Sales)");
	assert.equal(edited.data.guest.accessibilityNotes, "Late arrival");
	assert.equal((await call(DB, "PUT", `${base}/${gusId}`, { adminToken, body: { name: "Bob" } })).status, 409);
	assert.equal((await call(DB, "PUT", `${base}/${gusId}`, { browserId: guestBrowser, body: { rsvp: "yes" } })).status, 403);
	assert.equal((await call(DB, "PUT", `${base}/${missingMember}`, { adminToken, body: { rsvp: "yes" } })).status, 404);
	assert.equal((await call(DB, "PUT", `${base}/not-a-uuid`, { adminToken, body: { rsvp: "yes" } })).status, 400);
	assert.equal((await call(DB, "PUT", `${base}/${gusId}`, { adminToken, body: { rsvp: "yes", extra: 1 } })).status, 400);

	// Guests of other parties are never reachable.
	const other = await call(DB, "POST", "/api/parties", { browserId: strangerBrowser, body: { name: "Other Do", organiserName: "Zed" } });
	const crossEdit = await call(DB, "PUT", `/api/parties/${other.data.party.id}/guests/${gusId}`, { adminToken: other.data.adminToken, body: { rsvp: "yes" } });
	assert.equal(crossEdit.status, 404);
	const otherList = await call(DB, "GET", `/api/parties/${other.data.party.id}/guests`, { browserId: strangerBrowser });
	assert.deepEqual(otherList.data.guests.map((guest) => guest.name), ["Zed"]);

	// Removal uses the existing members route and the guest disappears from the list.
	assert.equal((await call(DB, "DELETE", `/api/parties/${base.split("/")[3]}/members/${plain.data.guest.id}`, { adminToken })).status, 200);
	const list = await call(DB, "GET", base, { adminToken });
	assert.ok(!list.data.guests.some((guest) => guest.name === "Bob"));
	assert.equal(list.data.summary.headcount, 2, "Nan + her plus-one");
});

test("adding guests respects the party size limit", async () => {
	const { DB, base, adminToken, partyId } = await setup();
	const insert = DB.sqlite.prepare("INSERT INTO party_members (id, party_id, browser_id, name, created_at) VALUES (?, ?, NULL, ?, ?)");
	for (let index = 2; index < MAX_PARTY_MEMBERS; index++) insert.run(crypto.randomUUID(), partyId, `Guest ${index}`, index);
	const full = await call(DB, "POST", base, { adminToken, body: { name: "One too many" } });
	assert.equal(full.status, 409);
	assert.match(full.data.error, /full/);
});

test("unclaimed guests are listed publicly by name only and can be claimed once", async () => {
	const { DB, base, adminToken, partyId, organiserId } = await setup();
	const nan = (await call(DB, "POST", base, { adminToken, body: { name: "Nan", dietaryNotes: "Secret", rsvp: "yes" } })).data.guest;
	const bob = (await call(DB, "POST", base, { adminToken, body: { name: "Bob" } })).data.guest;

	const unclaimed = await call(DB, "GET", `${base}/unclaimed`);
	assert.equal(unclaimed.status, 200);
	assert.equal(unclaimed.headers.get("cache-control"), "no-store");
	assert.deepEqual(unclaimed.data, { guests: [{ id: bob.id, name: "Bob" }, { id: nan.id, name: "Nan" }] });

	// Already-joined browsers cannot claim another row.
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: guestBrowser })).status, 409);
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/claim`)).status, 400, "browser id required");
	assert.equal((await call(DB, "POST", `${base}/not-a-uuid/claim`, { browserId: strangerBrowser })).status, 400);
	assert.equal((await call(DB, "POST", `${base}/${missingMember}/claim`, { browserId: strangerBrowser })).status, 404);

	const claimed = await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: strangerBrowser });
	assert.equal(claimed.status, 200, claimed.text);
	assert.deepEqual(claimed.data, { member: { id: nan.id, name: "Nan" } });

	// The claimer is now that member, keeping the organiser's RSVP details.
	const party = await call(DB, "GET", `/api/parties/${partyId}`, { browserId: strangerBrowser });
	assert.equal(party.data.me.id, nan.id);
	const mine = await call(DB, "GET", base, { browserId: strangerBrowser });
	const me = mine.data.guests.find((guest) => guest.isMe);
	assert.equal(me.rsvp, "yes");
	assert.equal(me.dietaryNotes, null, "organiser-written notes are not revealed to whoever claims the row");
	assert.deepEqual(me.organiserNoted, ["dietary"]);
	assert.ok(!mine.text.includes("Secret"));
	assert.equal(me.onApp, true);

	// Nobody else can claim it again, and it leaves the unclaimed list.
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: otherBrowser })).status, 409);
	assert.equal((await call(DB, "POST", `${base}/${organiserId}/claim`, { browserId: otherBrowser })).status, 409, "joined members cannot be claimed");
	assert.deepEqual((await call(DB, "GET", `${base}/unclaimed`)).data.guests.map((guest) => guest.name), ["Bob"]);

	// A guest of another party cannot be claimed through this party.
	const other = await call(DB, "POST", "/api/parties", { browserId: organiserBrowser, body: { name: "Other", organiserName: "O" } });
	assert.equal((await call(DB, "POST", `/api/parties/${other.data.party.id}/guests/${bob.id}/claim`, { browserId: otherBrowser })).status, 404);
});

test("the organiser exports a safe CSV", async () => {
	const { DB, base, adminToken } = await setup();
	await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { rsvp: "yes", plusOnes: 1, dietary: ["vegan", "gluten_free"], dietaryNotes: "Coeliac, \"very\" strict" } });
	await call(DB, "POST", base, { adminToken, body: { name: "=HYPERLINK(\"http://evil\")", accessibilityNotes: "@risk" } });

	const csv = await call(DB, "GET", `${base}/export.csv`, { adminToken });
	assert.equal(csv.status, 200);
	assert.match(csv.headers.get("content-type"), /^text\/csv/);
	assert.match(csv.headers.get("content-disposition"), /^attachment; filename="acme-christmas-do-guest-list\.csv"$/);
	assert.equal(csv.headers.get("cache-control"), "no-store");
	const lines = csv.text.replace(/^\uFEFF/, "").split("\r\n");
	assert.equal(lines[0], "Name,RSVP,Plus-ones,Dietary needs,Allergy and dietary notes,Accessibility notes,Using the app");
	// Rows created in the same millisecond have no fixed order, so compare as a set.
	assert.deepEqual(lines.slice(1).sort(), [
		"",
		"\"'=HYPERLINK(\"\"http://evil\"\")\",Not replied,0,,,'@risk,No",
		"Gus,Coming,1,Vegan; Gluten-free,\"Coeliac, \"\"very\"\" strict\",,Yes",
		"Olivia,Not replied,0,,,,Yes",
	]);

	assert.equal((await call(DB, "GET", `${base}/export.csv`, { browserId: guestBrowser })).status, 403);
	assert.equal((await call(DB, "GET", `${base}/export.csv`)).status, 403);
});

test("claiming an organiser-added guest never leaks the organiser's notes (attack reproduction)", async () => {
	const { DB, base, adminToken } = await setup();
	const nan = (await call(DB, "POST", base, {
		adminToken, body: { name: "Nan", dietaryNotes: "Coeliac, carries an EpiPen", accessibilityNotes: "Uses a wheelchair" },
	})).data.guest;
	// An outsider with only the invite link lists unclaimed names and claims Nan.
	const unclaimed = await call(DB, "GET", `${base}/unclaimed`);
	assert.ok(!unclaimed.text.includes("EpiPen"));
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: strangerBrowser })).status, 200);
	const asClaimer = await call(DB, "GET", base, { browserId: strangerBrowser });
	assert.ok(!asClaimer.text.includes("EpiPen") && !asClaimer.text.includes("wheelchair"), asClaimer.text);
	const me = asClaimer.data.guests.find((guest) => guest.isMe);
	assert.deepEqual(me.organiserNoted, ["dietary", "accessibility"]);
	assert.equal(me.addedByOrganiser, true);
	// PUT /me responses don't leak them either.
	const rsvp = await call(DB, "PUT", `${base}/me`, { browserId: strangerBrowser, body: { rsvp: "yes" } });
	assert.ok(!rsvp.text.includes("EpiPen") && !rsvp.text.includes("wheelchair"));
	// The organiser still sees them.
	const asAdmin = await call(DB, "GET", base, { adminToken });
	assert.equal(asAdmin.data.guests.find((guest) => guest.id === nan.id).dietaryNotes, "Coeliac, carries an EpiPen");

	// A note the guest writes themselves is theirs to see; the other organiser note stays hidden.
	const own = await call(DB, "PUT", `${base}/me`, { browserId: strangerBrowser, body: { dietaryNotes: "No shellfish" } });
	assert.equal(own.data.guest.dietaryNotes, "No shellfish");
	assert.equal(own.data.guest.accessibilityNotes, null);
	assert.deepEqual(own.data.guest.organiserNoted, ["accessibility"]);
});

test("organiser edits flag notes only when they change, so a guest's own notes stay visible to them", async () => {
	const { DB, base, adminToken, gusId } = await setup();
	await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { dietaryNotes: "Vegan-ish", accessibilityNotes: "Hearing aid" } });
	// The organiser's edit form re-sends the same dietary note and changes the accessibility one.
	await call(DB, "PUT", `${base}/${gusId}`, { adminToken, body: { rsvp: "maybe", dietaryNotes: "Vegan-ish", accessibilityNotes: "Needs a seat" } });
	const me = (await call(DB, "GET", base, { browserId: guestBrowser })).data.guests.find((guest) => guest.isMe);
	assert.equal(me.dietaryNotes, "Vegan-ish");
	assert.equal(me.accessibilityNotes, null);
	assert.deepEqual(me.organiserNoted, ["accessibility"]);
});

test("rsvpUpdatedAt changes only when the RSVP actually changes", async () => {
	const { DB, base, gusId } = await setup();
	await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { rsvp: "yes" } });
	DB.sqlite.prepare("UPDATE party_members SET rsvp_updated_at = 1 WHERE id = ?").run(gusId);
	const same = await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { rsvp: "yes", plusOnes: 1 } });
	assert.equal(same.data.guest.rsvpUpdatedAt, 1);
	const changed = await call(DB, "PUT", `${base}/me`, { browserId: guestBrowser, body: { rsvp: "no" } });
	assert.ok(changed.data.guest.rsvpUpdatedAt > 1);
});

test("the organiser can unlink a device; leaving an organiser-added row unlinks instead of deleting", async () => {
	const { DB, base, adminToken, partyId, gusId } = await setup();
	const nan = (await call(DB, "POST", base, { adminToken, body: { name: "Nan", rsvp: "yes" } })).data.guest;
	await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: strangerBrowser });

	assert.equal((await call(DB, "POST", `${base}/${nan.id}/unlink`, { browserId: guestBrowser })).status, 403);
	assert.equal((await call(DB, "POST", `${base}/${missingMember}/unlink`, { adminToken })).status, 404);
	assert.equal((await call(DB, "POST", `${base}/not-a-uuid/unlink`, { adminToken })).status, 400);
	const unlinked = await call(DB, "POST", `${base}/${nan.id}/unlink`, { adminToken });
	assert.equal(unlinked.status, 200);
	assert.equal(unlinked.data.guest.onApp, false);
	assert.equal(unlinked.data.guest.claimable, false, "a plain unlink keeps the name closed");
	assert.equal((await call(DB, "GET", base, { browserId: strangerBrowser })).status, 403, "the device is no longer a member");
	assert.deepEqual((await call(DB, "GET", `${base}/unclaimed`)).data.guests, []);
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: otherBrowser })).status, 409);
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/unlink`, { adminToken, body: { reopen: "yes" } })).status, 400);
	assert.equal((await call(DB, "POST", `${base}/${nan.id}/unlink`, { adminToken, body: { other: true } })).status, 400);
	const reopened = await call(DB, "POST", `${base}/${nan.id}/unlink`, { adminToken, body: { reopen: true } });
	assert.equal(reopened.status, 200, reopened.text);
	assert.equal(reopened.data.guest.claimable, true);
	assert.deepEqual((await call(DB, "GET", `${base}/unclaimed`)).data.guests.map((guest) => guest.name), ["Nan"]);

	// Claim again, then "Leave": the organiser's row (and RSVP) survive; only the device is detached.
	await call(DB, "POST", `${base}/${nan.id}/claim`, { browserId: otherBrowser });
	const left = await call(DB, "DELETE", `/api/parties/${partyId}/members/${nan.id}`, { browserId: otherBrowser });
	assert.equal(left.status, 200);
	const row = DB.sqlite.prepare("SELECT browser_id, rsvp FROM party_members WHERE id = ?").get(nan.id);
	assert.deepEqual({ ...row }, { browser_id: null, rsvp: "yes" });

	// Members who joined themselves are still deleted when they leave; the organiser can delete anyone.
	assert.equal((await call(DB, "DELETE", `/api/parties/${partyId}/members/${gusId}`, { browserId: guestBrowser })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM party_members WHERE id = ?").get(gusId).n, 0);
	assert.equal((await call(DB, "DELETE", `/api/parties/${partyId}/members/${nan.id}`, { adminToken })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM party_members WHERE id = ?").get(nan.id).n, 0);
});
