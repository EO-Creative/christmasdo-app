import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";
import { remainderOffset, splitEqually } from "../shared/budget.ts";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const samBrowser = "22222222-2222-4222-8222-222222222222";
const joBrowser = "33333333-3333-4333-8333-333333333333";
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

/** A party with the organiser (Olivia), Sam and Jo as members, in that join order. */
async function setup(overrides = {}) {
	const DB = createTestD1();
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser,
		body: { name: "Acme Christmas Do", organiserName: "Olivia", budgetPerHeadPence: 5000, ...overrides },
	});
	assert.equal(created.status, 201, created.text);
	const { party, adminToken, member: olivia } = created.data;
	const join = async (browserId, name) => {
		const response = await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId, body: { name } });
		assert.equal(response.status, 201, response.text);
		return response.data.member;
	};
	// Member order is join time, then insertion order, so this is always Olivia, Sam, Jo.
	const sam = await join(samBrowser, "Sam");
	const jo = await join(joBrowser, "Jo");
	const base = `/api/parties/${party.id}/budget`;
	return { DB, party, adminToken, olivia, sam, jo, base };
}

function equalExpense(paidBy, memberIds, overrides = {}) {
	return { description: "Venue deposit", amountPence: 1000, category: "deposit", paidByMemberId: paidBy, splitMode: "equal", memberIds, ...overrides };
}

test("an empty budget returns zero totals and the party budget per head", async () => {
	const { DB, base } = await setup();
	const response = await call(DB, "GET", base, { browserId: samBrowser });
	assert.equal(response.status, 200, response.text);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	assert.equal(response.data.currency, "GBP");
	assert.equal(response.data.budgetPerHeadPence, 5000);
	assert.equal(response.data.memberCount, 3);
	assert.deepEqual(response.data.expenses, []);
	assert.deepEqual(response.data.settleUp, []);
	assert.deepEqual(response.data.totals, {
		spentPence: 0, perHeadPence: 0, perHeadPeople: 3, perHeadBasis: "notDeclined", plannedPence: 0, byCategory: [],
	});
	assert.deepEqual(response.data.declinedMemberIds, []);
	assert.equal(response.data.balances.length, 3);
});

test("equal splits store resolved shares, rotating remainder pennies by expense, and balances settle", async () => {
	const { DB, base, olivia, sam, jo } = await setup();
	const browserOf = { [olivia.id]: organiserBrowser, [sam.id]: samBrowser, [jo.id]: joBrowser };
	// Ask in a scrambled order: the stored order follows join order (Olivia, Sam, Jo).
	const created = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [jo.id, olivia.id, sam.id]) });
	assert.equal(created.status, 201, created.text);
	const expected = splitEqually(1000, [olivia.id, sam.id, jo.id], remainderOffset(created.data.expense.id, 3));
	assert.deepEqual(created.data.expense.shares, expected);
	assert.deepEqual(expected.map((share) => share.sharePence).sort(), [333, 333, 334]);
	const owed = Object.fromEntries(expected.map((share) => [share.memberId, share.sharePence]));
	const stored = DB.sqlite.prepare("SELECT SUM(share_pence) AS total FROM expense_shares").get();
	assert.equal(stored.total, 1000);

	const budget = (await call(DB, "GET", base, { browserId: joBrowser })).data;
	assert.equal(budget.totals.spentPence, 1000);
	assert.equal(budget.totals.perHeadPence, 333);
	assert.deepEqual(budget.totals.byCategory, [{ category: "deposit", amountPence: 1000 }]);
	const balance = Object.fromEntries(budget.balances.map((entry) => [entry.memberId, entry.balancePence]));
	assert.deepEqual(balance, { [olivia.id]: -owed[olivia.id], [sam.id]: 1000 - owed[sam.id], [jo.id]: -owed[jo.id] });
	assert.deepEqual(
		[...budget.settleUp].sort((first, second) => first.fromMemberId.localeCompare(second.fromMemberId)),
		[
			{ fromMemberId: olivia.id, toMemberId: sam.id, amountPence: owed[olivia.id] },
			{ fromMemberId: jo.id, toMemberId: sam.id, amountPence: owed[jo.id] },
		].sort((first, second) => first.fromMemberId.localeCompare(second.fromMemberId)),
	);
	assert.equal(budget.expenses[0].unallocatedPence, 0);
	assert.equal(budget.expenses[0].createdByMemberId, sam.id);

	// Recording the suggested payments settles everyone.
	for (const transfer of budget.settleUp) {
		const paid = await call(DB, "POST", `${base}/payments`, { browserId: browserOf[transfer.fromMemberId], body: transfer });
		assert.equal(paid.status, 201, paid.text);
	}
	const settled = (await call(DB, "GET", base, { browserId: joBrowser })).data;
	assert.deepEqual(settled.settleUp, []);
	assert.ok(settled.balances.every((entry) => entry.balancePence === 0));
	assert.equal(settled.payments.length, 2);
});

test("exact splits must add up to the amount", async () => {
	const { DB, base, olivia, sam, jo } = await setup();
	const body = {
		description: "Taxi home", amountPence: 2550, category: "transport", paidByMemberId: jo.id, splitMode: "exact",
		shares: [{ memberId: sam.id, sharePence: 1500 }, { memberId: olivia.id, sharePence: 1000 }, { memberId: jo.id, sharePence: 0 }],
	};
	const wrong = await call(DB, "POST", `${base}/expenses`, { browserId: joBrowser, body });
	assert.equal(wrong.status, 400);
	assert.match(wrong.data.error, /must match/);
	assert.equal(wrong.data.error, "The shares add up to £25.00 but the expense is £25.50. They must match exactly.");

	body.shares[2].sharePence = 50;
	const created = await call(DB, "POST", `${base}/expenses`, { browserId: joBrowser, body });
	assert.equal(created.status, 201, created.text);
	assert.deepEqual(created.data.expense.shares, [
		{ memberId: olivia.id, sharePence: 1000 },
		{ memberId: sam.id, sharePence: 1500 },
		{ memberId: jo.id, sharePence: 50 },
	]);
});

test("expense validation rejects bad input with { error }", async () => {
	const { DB, base, sam, jo } = await setup();
	const other = await setup();
	const cases = [
		[{ ...equalExpense(sam.id, [sam.id]), amountPence: 0 }, /amount/],
		[{ ...equalExpense(sam.id, [sam.id]), amountPence: 12.5 }, /amount/],
		[{ ...equalExpense(sam.id, [sam.id]), amountPence: "1000" }, /amount/],
		[{ ...equalExpense(sam.id, [sam.id]), amountPence: 10_000_001 }, /amount/],
		[{ ...equalExpense(sam.id, [sam.id]), description: "  " }, /Description is required/],
		[{ ...equalExpense(sam.id, [sam.id]), description: "x".repeat(101) }, /100 characters/],
		[{ ...equalExpense(sam.id, [sam.id]), category: "fun" }, /category/],
		[{ ...equalExpense(sam.id, [sam.id]), splitMode: "percent" }, /equal or exact/],
		[equalExpense("not-a-uuid", [sam.id]), /Choose who paid/],
		[equalExpense(other.sam.id, [sam.id]), /not part of this party/],
		[equalExpense(sam.id, []), /at least one person/],
		[equalExpense(sam.id, [sam.id, sam.id]), /only appear once/],
		[equalExpense(sam.id, [other.jo.id]), /must be part of this party/],
		[{ ...equalExpense(sam.id, [sam.id]), shares: [] }, /only allowed with an exact split/],
		[{ ...equalExpense(sam.id, [sam.id]), extra: 1 }, /Unknown field: extra/],
		[{ ...equalExpense(sam.id, undefined), splitMode: "exact", shares: [{ memberId: jo.id, sharePence: -1 }] }, /zero or more/],
		[{ ...equalExpense(sam.id, undefined), splitMode: "exact", shares: [{ memberId: jo.id, sharePence: 500, note: "x" }] }, /Unknown field/],
		[{ ...equalExpense(sam.id, undefined), splitMode: "exact", shares: [{ memberId: jo.id, sharePence: 500 }, { memberId: jo.id, sharePence: 500 }] }, /only appear once/],
		[{ ...equalExpense(sam.id, undefined), splitMode: "exact", shares: ["x"] }, /person and an amount/],
	];
	for (const [body, pattern] of cases) {
		const response = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body });
		assert.equal(response.status, 400, `${JSON.stringify(body)} → ${response.text}`);
		assert.match(response.data.error, pattern);
	}
	const malformed = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: "{" });
	assert.equal(malformed.status, 400);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM expenses").get().n, 0);
});

test("only members can read or add, and parties are isolated", async () => {
	const { DB, base, sam, party } = await setup();
	assert.equal((await call(DB, "GET", base, { browserId: strangerBrowser })).status, 403);
	assert.equal((await call(DB, "GET", base)).status, 403);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/budget`, { browserId: samBrowser })).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/nope/budget", { browserId: samBrowser })).status, 400);
	const denied = await call(DB, "POST", `${base}/expenses`, { browserId: strangerBrowser, body: equalExpense(sam.id, [sam.id]) });
	assert.equal(denied.status, 403);
	assert.equal(denied.data.error, "Join this party first.");

	// A second party in the same database never sees the first party's expenses.
	await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [sam.id]) });
	const second = await call(DB, "POST", "/api/parties", { browserId: strangerBrowser, body: { name: "Other Do", organiserName: "Zed" } });
	const secondBudget = await call(DB, "GET", `/api/parties/${second.data.party.id}/budget`, { browserId: strangerBrowser });
	assert.equal(secondBudget.status, 200);
	assert.deepEqual(secondBudget.data.expenses, []);
	assert.notEqual(second.data.party.id, party.id);
});

test("editing and deleting: own expenses, or any as organiser", async () => {
	const { DB, base, adminToken, olivia, sam, jo } = await setup();
	const created = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [sam.id, jo.id]) });
	const expenseId = created.data.expense.id;

	const byJo = await call(DB, "PUT", `${base}/expenses/${expenseId}`, { browserId: joBrowser, body: equalExpense(sam.id, [jo.id]) });
	assert.equal(byJo.status, 403);
	const byStranger = await call(DB, "DELETE", `${base}/expenses/${expenseId}`, { browserId: strangerBrowser });
	assert.equal(byStranger.status, 403);

	const bySam = await call(DB, "PUT", `${base}/expenses/${expenseId}`, {
		browserId: samBrowser,
		body: equalExpense(jo.id, [olivia.id, jo.id], { description: "Bowling", category: "activity", amountPence: 3001 }),
	});
	assert.equal(bySam.status, 200, bySam.text);
	const rows = DB.sqlite.prepare("SELECT member_id, share_pence FROM expense_shares WHERE expense_id = ?").all(expenseId);
	const expectedShares = splitEqually(3001, [olivia.id, jo.id], remainderOffset(expenseId, 2));
	assert.deepEqual(
		Object.fromEntries(rows.map((entry) => [entry.member_id, entry.share_pence])),
		Object.fromEntries(expectedShares.map((share) => [share.memberId, share.sharePence])),
	);
	const row = DB.sqlite.prepare("SELECT description, category, amount_pence, paid_by_member_id FROM expenses WHERE id = ?").get(expenseId);
	assert.deepEqual({ ...row }, { description: "Bowling", category: "activity", amount_pence: 3001, paid_by_member_id: jo.id });

	// The organiser token works even from a browser that did not create it.
	const byAdmin = await call(DB, "PUT", `${base}/expenses/${expenseId}`, { adminToken, body: equalExpense(jo.id, [jo.id]) });
	assert.equal(byAdmin.status, 200, byAdmin.text);

	assert.equal((await call(DB, "DELETE", `${base}/expenses/${missingId}`, { adminToken })).status, 404);
	assert.equal((await call(DB, "DELETE", `${base}/expenses/bad`, { adminToken })).status, 400);
	assert.equal((await call(DB, "DELETE", `${base}/expenses/${expenseId}`, { browserId: samBrowser })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_shares").get().n, 0, "shares cascade");

	const another = await call(DB, "POST", `${base}/expenses`, { browserId: joBrowser, body: equalExpense(jo.id, [jo.id]) });
	assert.equal((await call(DB, "DELETE", `${base}/expenses/${another.data.expense.id}`, { adminToken })).status, 200);
});

test("expenses from another party cannot be edited through this party", async () => {
	const first = await setup();
	const created = await call(first.DB, "POST", `${first.base}/expenses`, { browserId: samBrowser, body: equalExpense(first.sam.id, [first.sam.id]) });
	const second = await call(first.DB, "POST", "/api/parties", { browserId: samBrowser, body: { name: "Second", organiserName: "Sam" } });
	const response = await call(first.DB, "DELETE", `/api/parties/${second.data.party.id}/budget/expenses/${created.data.expense.id}`, {
		adminToken: second.data.adminToken,
	});
	assert.equal(response.status, 404);
});

test("the expense cap is enforced atomically", async () => {
	const { DB, base, sam, party } = await setup();
	const insert = DB.sqlite.prepare(`INSERT INTO expenses (id, party_id, description, amount_pence, paid_by_member_id, category, split_mode,
		created_by_member_id, created_at, updated_at) VALUES (?, ?, 'x', 1, ?, 'other', 'equal', ?, 1, 1)`);
	for (let index = 0; index < 300; index++) insert.run(crypto.randomUUID(), party.id, sam.id, sam.id);
	const response = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [sam.id]) });
	assert.equal(response.status, 409);
	assert.match(response.data.error, /300 expenses/);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM expenses").get().n, 300);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM expense_shares").get().n, 0);
});

test("payments: validation and who can undo them", async () => {
	const { DB, base, adminToken, olivia, sam, jo } = await setup();
	const bad = [
		[{ fromMemberId: sam.id, toMemberId: sam.id, amountPence: 100 }, /cannot pay themselves/],
		[{ fromMemberId: sam.id, toMemberId: jo.id, amountPence: 0 }, /payment/],
		[{ fromMemberId: sam.id, toMemberId: missingId, amountPence: 100 }, /not part of this party/],
		[{ fromMemberId: sam.id, toMemberId: jo.id, amountPence: 100, note: "x" }, /Unknown field/],
	];
	for (const [body, pattern] of bad) {
		const response = await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body });
		assert.equal(response.status, 400, response.text);
		assert.match(response.data.error, pattern);
	}
	assert.equal((await call(DB, "POST", `${base}/payments`, { browserId: strangerBrowser, body: { fromMemberId: sam.id, toMemberId: jo.id, amountPence: 1 } })).status, 403);

	const paid = await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body: { fromMemberId: sam.id, toMemberId: jo.id, amountPence: 2000 } });
	assert.equal(paid.status, 201, paid.text);
	const budget = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	const balance = Object.fromEntries(budget.balances.map((entry) => [entry.memberId, entry.balancePence]));
	assert.deepEqual(balance, { [olivia.id]: 0, [sam.id]: 2000, [jo.id]: -2000 });

	// Olivia (a member, not involved, not the recorder, no admin token) cannot undo it; Jo (involved) can.
	assert.equal((await call(DB, "DELETE", `${base}/payments/${paid.data.payment.id}`, { browserId: organiserBrowser })).status, 403);
	assert.equal((await call(DB, "DELETE", `${base}/payments/${paid.data.payment.id}`, { browserId: joBrowser })).status, 200);
	assert.equal((await call(DB, "DELETE", `${base}/payments/${paid.data.payment.id}`, { adminToken })).status, 404);

	const again = await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body: { fromMemberId: sam.id, toMemberId: jo.id, amountPence: 5 } });
	assert.equal((await call(DB, "DELETE", `${base}/payments/${again.data.payment.id}`, { adminToken })).status, 200);
});

test("plan lines are organiser-only and feed the planned total", async () => {
	const { DB, base, adminToken } = await setup();
	const line = { label: "Bowling lanes", estimatedPence: 30_000, category: "activity" };
	assert.equal((await call(DB, "POST", `${base}/plan`, { browserId: samBrowser, body: line })).status, 403);
	assert.equal((await call(DB, "POST", `${base}/plan`, { adminToken, body: { ...line, estimatedPence: -1 } })).status, 400);
	assert.equal((await call(DB, "POST", `${base}/plan`, { adminToken, body: { ...line, category: "nope" } })).status, 400);
	assert.equal((await call(DB, "POST", `${base}/plan`, { adminToken, body: { ...line, label: "" } })).status, 400);

	const created = await call(DB, "POST", `${base}/plan`, { adminToken, body: line });
	assert.equal(created.status, 201, created.text);
	await call(DB, "POST", `${base}/plan`, { adminToken, body: { label: "Mulled wine", estimatedPence: 0, category: "drinks" } });
	const lineId = created.data.line.id;
	const updated = await call(DB, "PUT", `${base}/plan/${lineId}`, { adminToken, body: { ...line, estimatedPence: 32_000 } });
	assert.equal(updated.status, 200, updated.text);

	const budget = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	assert.equal(budget.totals.plannedPence, 32_000);
	assert.deepEqual(budget.plan.map((entry) => entry.label).sort(), ["Bowling lanes", "Mulled wine"]); // same-millisecond inserts tie

	assert.equal((await call(DB, "PUT", `${base}/plan/${missingId}`, { adminToken, body: line })).status, 404);
	assert.equal((await call(DB, "DELETE", `${base}/plan/${lineId}`, { browserId: samBrowser })).status, 403);
	assert.equal((await call(DB, "DELETE", `${base}/plan/${lineId}`, { adminToken })).status, 200);
	assert.equal((await call(DB, "DELETE", `${base}/plan/${lineId}`, { adminToken })).status, 404);
});

test("people with budget records cannot be removed, so debts cannot be erased", async () => {
	const { DB, base, adminToken, party, olivia, sam, jo } = await setup();
	await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [olivia.id, sam.id, jo.id], { amountPence: 900 }) });
	const before = (await call(DB, "GET", base, { browserId: samBrowser })).data;

	// Jo (a debtor) tries to leave; the organiser tries to remove Sam (the payer).
	const leave = await call(DB, "DELETE", `/api/parties/${party.id}/members/${jo.id}`, { browserId: joBrowser });
	assert.equal(leave.status, 409, leave.text);
	assert.equal(leave.data.error, "You can’t leave yet: you’re part of budget expenses — ask the organiser to take you out of those expenses.");
	const removePayer = await call(DB, "DELETE", `/api/parties/${party.id}/members/${sam.id}`, { adminToken });
	assert.equal(removePayer.status, 409);
	assert.equal(removePayer.data.error, "Sam can’t be removed yet: they’re part of budget expenses. Take them out of those expenses first.");

	const after = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	assert.deepEqual(after.balances, before.balances, "nothing was erased");
	assert.equal(after.memberCount, 3);

	// Payments block removal too.
	await call(DB, "POST", `${base}/payments`, { browserId: organiserBrowser, body: { fromMemberId: olivia.id, toMemberId: sam.id, amountPence: 300 } });
	await call(DB, "PUT", `${base}/expenses/${after.expenses[0].id}`, { adminToken, body: equalExpense(sam.id, [sam.id], { amountPence: 900 }) });
	assert.equal((await call(DB, "DELETE", `/api/parties/${party.id}/members/${olivia.id}`, { adminToken })).status, 409);
	// Jo is no longer in any expense or payment, so can now leave.
	assert.equal((await call(DB, "DELETE", `/api/parties/${party.id}/members/${jo.id}`, { browserId: joBrowser })).status, 200);
});

test("deleting a whole party still cascades through budget records", async () => {
	const { DB, base, adminToken, party, olivia, sam, jo } = await setup();
	await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [olivia.id, sam.id, jo.id]) });
	await call(DB, "POST", `${base}/payments`, { browserId: joBrowser, body: { fromMemberId: jo.id, toMemberId: sam.id, amountPence: 300 } });
	await call(DB, "POST", `${base}/plan`, { adminToken, body: { label: "Venue", estimatedPence: 100, category: "venue" } });
	await DB.prepare("DELETE FROM parties WHERE id = ?").bind(party.id).run();
	for (const table of ["parties", "party_members", "expenses", "expense_shares", "payments", "budget_plan"]) {
		assert.equal(DB.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, `${table} emptied`);
	}
});

test("payments: only the people involved or the organiser can record them, idempotently per requestId", async () => {
	const { DB, base, adminToken, sam, jo } = await setup();
	const transfer = { fromMemberId: jo.id, toMemberId: sam.id, amountPence: 1250 };
	const thirdParty = await call(DB, "POST", `${base}/payments`, { browserId: organiserBrowser, body: transfer });
	assert.equal(thirdParty.status, 403);
	assert.match(thirdParty.data.error, /two people involved/);
	assert.equal((await call(DB, "POST", `${base}/payments`, { adminToken, body: transfer })).status, 201, "organiser token may record");

	const requestId = "77777777-7777-4777-8777-777777777777";
	const first = await call(DB, "POST", `${base}/payments`, { browserId: joBrowser, body: { ...transfer, requestId } });
	assert.equal(first.status, 201, first.text);
	assert.equal(first.data.alreadyRecorded, false);
	const second = await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body: { ...transfer, requestId } });
	assert.equal(second.status, 200, second.text);
	assert.equal(second.data.alreadyRecorded, true);
	assert.equal(second.data.payment.id, first.data.payment.id);
	const conflicting = await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body: { ...transfer, amountPence: 1, requestId } });
	assert.equal(conflicting.status, 409);
	assert.equal((await call(DB, "POST", `${base}/payments`, { browserId: samBrowser, body: { ...transfer, requestId: "nope" } })).status, 400);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM payments").get().n, 2);

	// The same requestId in another party is independent.
	const other = await setup();
	const elsewhere = await call(other.DB, "POST", `${other.base}/payments`, {
		browserId: joBrowser, body: { fromMemberId: other.jo.id, toMemberId: other.sam.id, amountPence: 5, requestId },
	});
	assert.equal(elsewhere.status, 201);
});

test("per head follows the Guests headcount (RSVP yes + plus-ones), then non-decliners, then everyone", async () => {
	const { DB, base, olivia, sam, jo } = await setup();
	const rsvp = (browserId, body) => call(DB, "PUT", base.replace("/budget", "/guests/me"), { browserId, body });
	const created = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [olivia.id, sam.id, jo.id], { amountPence: 9000 }) });
	assert.equal(created.status, 201, created.text);

	// Nobody has replied: everyone who hasn't said no (all 3).
	let totals = (await call(DB, "GET", base, { browserId: samBrowser })).data.totals;
	assert.deepEqual([totals.perHeadPeople, totals.perHeadBasis, totals.perHeadPence], [3, "notDeclined", 3000]);

	// Jo says no: 2 not declined, and Jo is reported as declined.
	assert.equal((await rsvp(joBrowser, { rsvp: "no" })).status, 200);
	let budget = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	assert.deepEqual([budget.totals.perHeadPeople, budget.totals.perHeadBasis, budget.totals.perHeadPence], [2, "notDeclined", 4500]);
	assert.deepEqual(budget.declinedMemberIds, [jo.id]);

	// Sam says yes with 2 plus-ones: the Guests headcount (3) wins, matching the Guests summary.
	assert.equal((await rsvp(samBrowser, { rsvp: "yes", plusOnes: 2 })).status, 200);
	budget = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	const guests = (await call(DB, "GET", base.replace("/budget", "/guests"), { browserId: samBrowser })).data;
	assert.equal(guests.summary.headcount, 3);
	assert.deepEqual([budget.totals.perHeadPeople, budget.totals.perHeadBasis, budget.totals.perHeadPence], [3, "coming", 3000]);

	// Everyone says no: fall back to every member.
	assert.equal((await rsvp(samBrowser, { rsvp: "no" })).status, 200);
	assert.equal((await rsvp(organiserBrowser, { rsvp: "no" })).status, 200);
	totals = (await call(DB, "GET", base, { browserId: samBrowser })).data.totals;
	assert.deepEqual([totals.perHeadPeople, totals.perHeadBasis, totals.perHeadPence], [3, "members", 3000]);
});
