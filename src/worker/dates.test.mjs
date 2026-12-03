import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const guestBrowser = "22222222-2222-4222-8222-222222222222";
const strangerBrowser = "33333333-3333-4333-8333-333333333333";
const thirdBrowser = "55555555-5555-4555-8555-555555555555";
const missingParty = "44444444-4444-4444-8444-444444444444";
const missingOption = "66666666-6666-4666-8666-666666666666";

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

/** A party with the organiser (Olivia) and a guest (Sam). */
async function setup(DB = createTestD1(), overrides = {}) {
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser,
		body: { name: "Acme Christmas Do", organiserName: "Olivia", ...overrides },
	});
	assert.equal(created.status, 201, created.text);
	const { party, adminToken } = created.data;
	const joined = await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId: guestBrowser, body: { name: "Sam" } });
	assert.equal(joined.status, 201);
	const base = `/api/parties/${party.id}/dates`;
	const admin = (method, path, body) => call(DB, method, `${base}${path}`, { browserId: organiserBrowser, adminToken, body });
	const guest = (method, path, body) => call(DB, method, `${base}${path}`, { browserId: guestBrowser, body });
	return { DB, party, adminToken, base, admin, guest };
}

const idFor = (view, date) => view.options.find((option) => option.date === date).id;

test("an empty poll is open with every member pending", async () => {
	const { guest } = await setup();
	const response = await guest("GET", "");
	assert.equal(response.status, 200);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(response.data.poll, { status: "open", deadline: null, chosenOptionId: null, acceptingAnswers: true });
	assert.deepEqual(response.data.options, []);
	assert.deepEqual(response.data.pending.map((member) => member.name).sort(), ["Olivia", "Sam"]);
	assert.equal(response.data.memberCount, 2);
	assert.equal(response.data.respondedCount, 0);
	assert.equal(response.data.maxOptions, 30);
	assert.equal(typeof response.data.myMemberId, "string");
});

test("reading needs membership or the organiser token", async () => {
	const { DB, party, base, adminToken } = await setup();
	assert.equal((await call(DB, "GET", base, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "GET", base)).status, 403);
	const organiserElsewhere = await call(DB, "GET", base, { browserId: strangerBrowser, adminToken });
	assert.equal(organiserElsewhere.status, 200);
	assert.equal(organiserElsewhere.data.myMemberId, null);
	assert.deepEqual(organiserElsewhere.data.myAnswers, {});
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/dates`, { browserId: guestBrowser })).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/not-a-party/dates", { browserId: guestBrowser })).status, 400);
	assert.ok(party.id);
});

test("the organiser adds single and bulk dates; duplicates are skipped", async () => {
	const { admin, guest } = await setup();
	const single = await admin("POST", "/options", { date: "2026-12-11", startTime: "19:00", label: "After work" });
	assert.equal(single.status, 201, single.text);
	assert.deepEqual(single.data.options.map(({ date, startTime, label }) => ({ date, startTime, label })),
		[{ date: "2026-12-11", startTime: "19:00", label: "After work" }]);

	const bulk = await admin("POST", "/options", { dates: ["2026-12-18", "2026-12-04", "2026-12-18", "2026-12-11"] });
	assert.equal(bulk.status, 201, bulk.text);
	assert.deepEqual(bulk.data.options.map((option) => `${option.date}${option.startTime ? ` ${option.startTime}` : ""}`),
		["2026-12-04", "2026-12-11", "2026-12-11 19:00", "2026-12-18"], "same day with a different time is a separate option");

	const again = await admin("POST", "/options", { date: "2026-12-04" });
	assert.equal(again.status, 409);
	assert.match(again.data.error, /already/);
	assert.equal((await admin("POST", "/options", { dates: ["2026-12-04", "2026-12-18"] })).status, 409);

	const notAdmin = await guest("POST", "/options", { date: "2026-12-05" });
	assert.equal(notAdmin.status, 403);
	assert.match(notAdmin.data.error, /organiser/);
});

test("adding dates validates input strictly", async () => {
	const { admin } = await setup();
	const invalid = [
		{}, { date: "2026-12-11", dates: ["2026-12-12"] }, { date: "2026-02-30" }, { date: "11/12/2026" }, { date: 20261211 },
		{ dates: [] }, { dates: "2026-12-11" }, { dates: ["2026-12-11", "bad"] }, { dates: Array.from({ length: 31 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`) },
		{ date: "2026-12-11", startTime: "25:00" }, { date: "2026-12-11", startTime: "7pm" },
		{ date: "2026-12-11", label: "x".repeat(61) }, { date: "2026-12-11", label: "bad\u0007" }, { date: "2026-12-11", extra: true },
	];
	for (const body of invalid) {
		const response = await admin("POST", "/options", body);
		assert.equal(response.status, 400, `${JSON.stringify(body).slice(0, 80)} → ${response.text}`);
		assert.equal(typeof response.data.error, "string");
	}
	assert.equal((await admin("POST", "/options", "{oops")).status, 400);
});

test("a poll holds at most 30 dates", async () => {
	const { admin } = await setup();
	const january = Array.from({ length: 28 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`);
	assert.equal((await admin("POST", "/options", { dates: january })).status, 201);
	const tooMany = await admin("POST", "/options", { dates: ["2027-02-01", "2027-02-02", "2027-02-03"] });
	assert.equal(tooMany.status, 409);
	assert.match(tooMany.data.error, /room for 2 more/);
	assert.equal((await admin("POST", "/options", { dates: ["2027-02-01", "2027-02-02"] })).status, 201);
	const full = await admin("POST", "/options", { date: "2027-02-03" });
	assert.equal(full.status, 409);
	assert.match(full.data.error, /maximum of 30/);
});

test("members answer every option in one request and see the ranking", async () => {
	const { DB, admin, guest, base } = await setup();
	const { data: view } = await admin("POST", "/options", { dates: ["2026-12-10", "2026-12-11", "2026-12-12"] });
	const [thu, fri, sat] = ["2026-12-10", "2026-12-11", "2026-12-12"].map((date) => idFor(view, date));

	const mine = await guest("PUT", "/answers", { answers: { [thu]: "maybe", [fri]: "yes", [sat]: "no" } });
	assert.equal(mine.status, 200, mine.text);
	assert.deepEqual(mine.data.myAnswers, { [thu]: "maybe", [fri]: "yes", [sat]: "no" });
	assert.equal(mine.headers.get("Cache-Control"), "no-store");
	const organiser = await admin("PUT", "/answers", { answers: { [thu]: "yes", [fri]: "yes", [sat]: "maybe" } });
	assert.equal(organiser.status, 200);

	const final = organiser.data;
	assert.deepEqual(final.ranking, [fri, thu, sat]);
	assert.deepEqual(final.bestOptionIds, [fri]);
	const friday = final.options.find((option) => option.id === fri);
	assert.deepEqual(friday.counts, { yes: 2, maybe: 0, no: 0 });
	assert.deepEqual([...friday.respondents.yes].sort(), ["Olivia", "Sam"]);
	assert.equal(friday.score, 4);
	assert.equal(friday.worksForEveryone, true);
	assert.equal(final.options.find((option) => option.id === sat).worksForEveryone, false);
	assert.equal(final.respondedCount, 2);
	assert.deepEqual(final.pending, []);
	assert.equal(final.members.find((member) => member.name === "Sam").answers[sat], "no");

	// Change one answer and clear another.
	const changed = await guest("PUT", "/answers", { answers: { [sat]: "yes", [thu]: null } });
	assert.deepEqual(changed.data.myAnswers, { [fri]: "yes", [sat]: "yes" });
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_responses").get().n, 5);

	// A third member who has not answered shows up as pending and breaks "works for everyone".
	await call(DB, "POST", base.replace("/dates", "/members"), { browserId: thirdBrowser, body: { name: "Priya" } });
	const withPriya = await guest("GET", "");
	assert.deepEqual(withPriya.data.pending.map((member) => member.name), ["Priya"]);
	assert.equal(withPriya.data.options.find((option) => option.id === fri).worksForEveryone, false);
});

test("answers are validated and scoped to this party", async () => {
	const { DB, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	const optionId = view.options[0].id;
	const other = await setup(DB);
	const { data: otherView } = await other.admin("POST", "/options", { date: "2026-12-11" });
	const otherOption = otherView.options[0].id;

	const invalid = [
		{}, { answers: {} }, { answers: [] }, { answers: null }, { answers: { [optionId]: "Yes" } },
		{ answers: { [optionId]: 1 } }, { answers: { "not-an-id": "yes" } }, { answers: { [optionId]: "yes" }, extra: 1 },
		{ answers: Object.fromEntries(Array.from({ length: 31 }, (_, i) => [`${String(i).padStart(8, "0")}-1111-4111-8111-111111111111`, "yes"])) },
	];
	for (const body of invalid) {
		const response = await guest("PUT", "/answers", body);
		assert.equal(response.status, 400, `${JSON.stringify(body).slice(0, 60)} → ${response.text}`);
	}
	assert.equal((await guest("PUT", "/answers", { answers: { [missingOption]: "yes" } })).status, 404);
	const crossParty = await guest("PUT", "/answers", { answers: { [otherOption]: "yes" } });
	assert.equal(crossParty.status, 404, "an option from another party is rejected");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_responses").get().n, 0);

	const stranger = await call(DB, "PUT", `${other.base}/answers`, { browserId: strangerBrowser, body: { answers: { [otherOption]: "yes" } } });
	assert.equal(stranger.status, 403);
	assert.match(stranger.data.error, /Join/);

	// The other party's poll never leaks into this one.
	const mine = await guest("GET", "");
	assert.deepEqual(mine.data.options.map((option) => option.id), [optionId]);
});

test("organiser removes options; answers to them disappear", async () => {
	const { DB, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { dates: ["2026-12-10", "2026-12-11"] });
	const [thu, fri] = view.options.map((option) => option.id);
	await guest("PUT", "/answers", { answers: { [thu]: "yes", [fri]: "no" } });

	assert.equal((await guest("DELETE", `/options/${thu}`)).status, 403);
	assert.equal((await admin("DELETE", "/options/nope")).status, 400);
	assert.equal((await admin("DELETE", `/options/${missingOption}`)).status, 404);
	const removed = await admin("DELETE", `/options/${thu}`);
	assert.equal(removed.status, 200);
	assert.deepEqual(removed.data.options.map((option) => option.id), [fri]);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_responses").get().n, 1);
});

test("deadline and open/close settings", async () => {
	const { admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	const optionId = view.options[0].id;
	const deadline = Date.now() + 3 * 86_400_000;

	assert.equal((await guest("PATCH", "", { deadline })).status, 403);
	for (const body of [{}, { deadline: "tomorrow" }, { deadline: 1.5 }, { deadline: Date.now() - 1000 },
		{ deadline: Date.now() + 400 * 86_400_000 }, { status: "paused" }, { other: 1 }]) {
		assert.equal((await admin("PATCH", "", body)).status, 400, JSON.stringify(body));
	}
	const set = await admin("PATCH", "", { deadline });
	assert.equal(set.status, 200);
	assert.equal(set.data.poll.deadline, deadline);
	assert.equal(set.data.poll.acceptingAnswers, true);

	const closed = await admin("PATCH", "", { status: "closed" });
	assert.equal(closed.data.poll.status, "closed");
	assert.equal(closed.data.poll.deadline, deadline, "closing keeps the deadline");
	assert.equal(closed.data.poll.acceptingAnswers, false);
	const blocked = await guest("PUT", "/answers", { answers: { [optionId]: "yes" } });
	assert.equal(blocked.status, 409);
	assert.match(blocked.data.error, /closed/);
	assert.equal((await admin("POST", "/options", { date: "2026-12-12" })).status, 409);

	const reopened = await admin("PATCH", "", { status: "open", deadline: null });
	assert.deepEqual(reopened.data.poll, { status: "open", deadline: null, chosenOptionId: null, acceptingAnswers: true });
	assert.equal((await guest("PUT", "/answers", { answers: { [optionId]: "yes" } })).status, 200);
});

test("answers after the deadline are refused", async () => {
	const { DB, party, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	DB.sqlite.prepare("INSERT INTO date_polls (party_id, status, deadline, chosen_option_id, updated_at) VALUES (?, 'open', ?, NULL, ?)")
		.run(party.id, Date.now() - 60_000, Date.now());
	const response = await guest("PUT", "/answers", { answers: { [view.options[0].id]: "yes" } });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /deadline/);
	assert.equal((await guest("GET", "")).data.poll.acceptingAnswers, false);
});

test("locking in a date closes the poll and sets the party date and time", async () => {
	const { DB, party, admin, guest } = await setup(undefined, { startTime: "18:00" });
	const { data: view } = await admin("POST", "/options", { dates: ["2026-12-10", "2026-12-11"] });
	const [thu, fri] = view.options.map((option) => option.id);
	const { data: withTime } = await admin("POST", "/options", { date: "2026-12-12", startTime: "19:30" });
	const sat = idFor(withTime, "2026-12-12");

	assert.equal((await guest("POST", "/lock", { optionId: fri })).status, 403);
	assert.equal((await admin("POST", "/lock", {})).status, 400);
	assert.equal((await admin("POST", "/lock", { optionId: "nope" })).status, 400);
	assert.equal((await admin("POST", "/lock", { optionId: fri, extra: 1 })).status, 400);
	assert.equal((await admin("POST", "/lock", { optionId: missingOption })).status, 404);

	const locked = await admin("POST", "/lock", { optionId: fri });
	assert.equal(locked.status, 200, locked.text);
	assert.equal(locked.data.poll.status, "closed");
	assert.equal(locked.data.poll.chosenOptionId, fri);
	let row = DB.sqlite.prepare("SELECT event_date, start_time FROM parties WHERE id = ?").get(party.id);
	assert.deepEqual({ ...row }, { event_date: "2026-12-11", start_time: "18:00" }, "start time kept when the option has none");
	const partyView = await call(DB, "GET", `/api/parties/${party.id}`, { browserId: guestBrowser });
	assert.equal(partyView.data.party.eventDate, "2026-12-11");

	const blockedDelete = await admin("DELETE", `/options/${fri}`);
	assert.equal(blockedDelete.status, 409);
	assert.equal((await admin("DELETE", `/options/${thu}`)).status, 200, "other options can still be removed");

	// Locking a different option (even while closed) moves the date and takes the option's time.
	const relocked = await admin("POST", "/lock", { optionId: sat });
	assert.equal(relocked.data.poll.chosenOptionId, sat);
	row = DB.sqlite.prepare("SELECT event_date, start_time FROM parties WHERE id = ?").get(party.id);
	assert.deepEqual({ ...row }, { event_date: "2026-12-12", start_time: "19:30" });

	const reopened = await admin("PATCH", "", { status: "open" });
	assert.equal(reopened.data.poll.chosenOptionId, null);
	row = DB.sqlite.prepare("SELECT event_date FROM parties WHERE id = ?").get(party.id);
	assert.equal(row.event_date, "2026-12-12", "reopening leaves the party date alone");
});

test("deleting a party or a member cascades through the poll", async () => {
	const { DB, party, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	await guest("PUT", "/answers", { answers: { [view.options[0].id]: "yes" } });
	await admin("POST", "/lock", { optionId: view.options[0].id });

	const sam = view.members.find((member) => member.name === "Sam");
	DB.sqlite.prepare("DELETE FROM party_members WHERE id = ?").run(sam.id);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_responses").get().n, 0);

	DB.sqlite.prepare("DELETE FROM parties WHERE id = ?").run(party.id);
	for (const table of ["date_options", "date_polls"]) {
		assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
	}
});

/** Wraps a test D1 so `hook()` runs (synchronously, on the raw database) just before the next batch. */
function beforeNextBatch(DB, hook) {
	const batch = DB.batch.bind(DB);
	DB.batch = (statements) => {
		DB.batch = batch;
		hook();
		return batch(statements);
	};
}

test("an option deleted while answers are being saved gives a friendly 404, not a 500", async () => {
	const { DB, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	const optionId = view.options[0].id;
	beforeNextBatch(DB, () => DB.sqlite.prepare("DELETE FROM date_options WHERE id = ?").run(optionId));
	const response = await guest("PUT", "/answers", { answers: { [optionId]: "yes" } });
	assert.equal(response.status, 404, response.text);
	assert.match(response.data.error, /no longer in the poll/);
});

test("an option deleted while locking in gives a 404 and changes nothing", async () => {
	const { DB, party, admin } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	const optionId = view.options[0].id;
	beforeNextBatch(DB, () => DB.sqlite.prepare("DELETE FROM date_options WHERE id = ?").run(optionId));
	assert.equal((await admin("POST", "/lock", { optionId })).status, 404);
	assert.equal(DB.sqlite.prepare("SELECT event_date FROM parties WHERE id = ?").get(party.id).event_date, null);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_polls").get().n, 0, "batch rolled back");
});

test("the 30-date cap is enforced in SQL, all or nothing, even if the pre-check is raced", async () => {
	const { DB, party, admin } = await setup();
	assert.equal((await admin("POST", "/options", { dates: Array.from({ length: 27 }, (_, i) => `2027-01-${String(i + 1).padStart(2, "0")}`) })).status, 201);
	// Another request sneaks in two dates between the pre-check and the insert.
	const realPrepare = DB.prepare.bind(DB);
	DB.prepare = (sql) => {
		if (sql.includes("json_each")) {
			DB.prepare = realPrepare;
			for (const day of ["28", "29"]) {
				DB.sqlite.prepare("INSERT INTO date_options (id, party_id, date, start_time, label, created_at) VALUES (?, ?, ?, NULL, NULL, 1)")
					.run(crypto.randomUUID(), party.id, `2027-01-${day}`);
			}
		}
		return realPrepare(sql);
	};
	const response = await admin("POST", "/options", { dates: ["2027-02-01", "2027-02-02"] });
	assert.equal(response.status, 409, response.text);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM date_options").get().n, 29, "neither date was inserted");
	assert.equal((await admin("GET", "")).data.options.length, 29, "every option is returned, no silent LIMIT");
});

test("settings writes only touch the columns they change; reopening drops a passed deadline", async () => {
	const { DB, party, admin, guest } = await setup();
	const { data: view } = await admin("POST", "/options", { date: "2026-12-11" });
	const optionId = view.options[0].id;
	await admin("POST", "/lock", { optionId });
	const deadline = Date.now() + 86_400_000;
	const withDeadline = await admin("PATCH", "", { deadline });
	assert.equal(withDeadline.data.poll.status, "closed", "setting a deadline leaves status alone");
	assert.equal(withDeadline.data.poll.chosenOptionId, optionId, "and the locked-in choice");

	// A future deadline survives reopening.
	assert.equal((await admin("PATCH", "", { status: "open" })).data.poll.deadline, deadline);

	// A passed deadline is cleared on reopen so people can answer again.
	DB.sqlite.prepare("UPDATE date_polls SET status = 'closed', deadline = ? WHERE party_id = ?").run(Date.now() - 1000, party.id);
	const reopened = await admin("PATCH", "", { status: "open" });
	assert.equal(reopened.data.poll.deadline, null);
	assert.equal(reopened.data.poll.acceptingAnswers, true);
	assert.equal((await guest("PUT", "/answers", { answers: { [optionId]: "maybe" } })).status, 200);
});

test("organiser-added guests who aren't on the app aren't counted as pending", async () => {
	const { DB, party, adminToken, admin, guest } = await setup();
	const added = await call(DB, "POST", `/api/parties/${party.id}/guests`, { browserId: organiserBrowser, adminToken, body: { name: "Offline Owen" } });
	assert.equal(added.status, 201, added.text);
	await admin("POST", "/options", { dates: ["2026-12-11", "2026-12-18"] });
	const view = (await guest("GET", "")).data;
	assert.deepEqual(view.pending.map((member) => member.name).sort(), ["Olivia", "Sam"]);
	assert.equal(view.memberCount, 2);
	assert.ok(!view.members.some((member) => member.name === "Offline Owen"));

	await guest("PUT", "/answers", { answers: { [idFor(view, "2026-12-11")]: "yes", [idFor(view, "2026-12-18")]: "yes" } });
	const after = (await guest("GET", "")).data;
	assert.equal(after.respondedCount, 1);
	assert.equal(after.memberCount, 2);
	assert.deepEqual(after.pending.map((member) => member.name), ["Olivia"]);
});
