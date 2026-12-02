import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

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
	// Distinct join timestamps so the stable member order is deterministic.
	DB.sqlite.prepare("UPDATE party_members SET created_at = 1 WHERE id = ?").run(olivia.id);
	const sam = await join(samBrowser, "Sam");
	DB.sqlite.prepare("UPDATE party_members SET created_at = 2 WHERE id = ?").run(sam.id);
	const jo = await join(joBrowser, "Jo");
	DB.sqlite.prepare("UPDATE party_members SET created_at = 3 WHERE id = ?").run(jo.id);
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
	assert.deepEqual(response.data.totals, { spentPence: 0, perHeadPence: 0, plannedPence: 0, byCategory: [] });
	assert.equal(response.data.balances.length, 3);
});

test("equal splits store resolved shares with remainder pennies in member order, and balances settle", async () => {
	const { DB, base, olivia, sam, jo } = await setup();
	// Ask in a scrambled order: the stored order follows join order (Olivia, Sam, Jo).
	const created = await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [jo.id, olivia.id, sam.id]) });
	assert.equal(created.status, 201, created.text);
	assert.deepEqual(created.data.expense.shares, [
		{ memberId: olivia.id, sharePence: 334 },
		{ memberId: sam.id, sharePence: 333 },
		{ memberId: jo.id, sharePence: 333 },
	]);
	const stored = DB.sqlite.prepare("SELECT SUM(share_pence) AS total FROM expense_shares").get();
	assert.equal(stored.total, 1000);

	const budget = (await call(DB, "GET", base, { browserId: joBrowser })).data;
	assert.equal(budget.totals.spentPence, 1000);
	assert.equal(budget.totals.perHeadPence, 333);
	assert.deepEqual(budget.totals.byCategory, [{ category: "deposit", amountPence: 1000 }]);
	const balance = Object.fromEntries(budget.balances.map((entry) => [entry.memberId, entry.balancePence]));
	assert.deepEqual(balance, { [olivia.id]: -334, [sam.id]: 667, [jo.id]: -333 });
	assert.deepEqual(budget.settleUp, [
		{ fromMemberId: olivia.id, toMemberId: sam.id, amountPence: 334 },
		{ fromMemberId: jo.id, toMemberId: sam.id, amountPence: 333 },
	]);
	assert.equal(budget.expenses[0].unallocatedPence, 0);
	assert.equal(budget.expenses[0].createdByMemberId, sam.id);

	// Recording the suggested payments settles everyone.
	for (const transfer of budget.settleUp) {
		const paid = await call(DB, "POST", `${base}/payments`, { browserId: joBrowser, body: transfer });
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
	const rows = DB.sqlite.prepare("SELECT member_id, share_pence FROM expense_shares WHERE expense_id = ? ORDER BY share_pence DESC").all(expenseId);
	assert.deepEqual(rows.map((row) => ({ ...row })), [{ member_id: olivia.id, share_pence: 1501 }, { member_id: jo.id, share_pence: 1500 }]);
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

test("when someone leaves, their expenses go and lost shares show as unallocated while balances still sum to zero", async () => {
	const { DB, base, adminToken, olivia, sam, jo } = await setup();
	await call(DB, "POST", `${base}/expenses`, { browserId: samBrowser, body: equalExpense(sam.id, [olivia.id, sam.id, jo.id], { amountPence: 900 }) });
	await call(DB, "POST", `${base}/expenses`, { browserId: joBrowser, body: equalExpense(jo.id, [jo.id, sam.id], { amountPence: 400 }) });
	await call(DB, "POST", `${base}/payments`, { browserId: joBrowser, body: { fromMemberId: jo.id, toMemberId: sam.id, amountPence: 100 } });

	const removed = await call(DB, "DELETE", `/api/parties/${base.split("/")[3]}/members/${jo.id}`, { adminToken });
	assert.equal(removed.status, 200, removed.text);

	const budget = (await call(DB, "GET", base, { browserId: samBrowser })).data;
	assert.equal(budget.expenses.length, 1, "Jo's own expense is gone");
	assert.equal(budget.expenses[0].unallocatedPence, 300);
	assert.equal(budget.payments.length, 0);
	assert.equal(budget.balances.reduce((total, entry) => total + entry.balancePence, 0), 0);
	assert.deepEqual(budget.settleUp, [{ fromMemberId: olivia.id, toMemberId: sam.id, amountPence: 300 }]);
});
