import assert from "node:assert/strict";
import { test } from "node:test";
import {
	budgetUsage, computeBalances, remainderOffset, isExpenseCategory, isValidAmountPence, perHead, settleUp, splitEqually, sumPence, totalsByCategory,
} from "./budget.ts";

test("splitEqually gives the remainder pennies to the first people in order", () => {
	assert.deepEqual(splitEqually(1000, ["a", "b", "c"]), [
		{ memberId: "a", sharePence: 334 },
		{ memberId: "b", sharePence: 333 },
		{ memberId: "c", sharePence: 333 },
	]);
	assert.deepEqual(splitEqually(1001, ["a", "b", "c"]).map((share) => share.sharePence), [334, 334, 333]);
	assert.deepEqual(splitEqually(900, ["a", "b", "c"]).map((share) => share.sharePence), [300, 300, 300]);
	assert.deepEqual(splitEqually(2, ["a", "b", "c"]).map((share) => share.sharePence), [1, 1, 0]);
	assert.deepEqual(splitEqually(7, ["solo"]), [{ memberId: "solo", sharePence: 7 }]);
});

test("splitEqually always sums exactly and differs by at most a penny", () => {
	for (let amount = 0; amount < 400; amount += 7) {
		for (let people = 1; people <= 13; people++) {
			const ids = Array.from({ length: people }, (_, index) => `m${index}`);
			const shares = splitEqually(amount, ids).map((share) => share.sharePence);
			assert.equal(sumPence(shares), amount);
			assert.ok(Math.max(...shares) - Math.min(...shares) <= 1);
			assert.ok(shares.every(Number.isInteger));
		}
	}
	assert.equal(sumPence(splitEqually(10_000_000, Array.from({ length: 199 }, (_, index) => `m${index}`)).map((s) => s.sharePence)), 10_000_000);
});

test("splitEqually rotates remainder pennies from the offset, wrapping round", () => {
	assert.deepEqual(splitEqually(1001, ["a", "b", "c"], 1).map((share) => share.sharePence), [333, 334, 334]);
	assert.deepEqual(splitEqually(1001, ["a", "b", "c"], 2).map((share) => share.sharePence), [334, 333, 334]);
	assert.deepEqual(splitEqually(1001, ["a", "b", "c"], 5).map((share) => share.sharePence), [334, 333, 334]);
	assert.deepEqual(splitEqually(1000, ["a", "b", "c"], 2).map((share) => [share.memberId, share.sharePence]), [["a", 333], ["b", 333], ["c", 334]]);
	for (let offset = -3; offset < 8; offset++) {
		assert.equal(sumPence(splitEqually(1234, ["a", "b", "c", "d", "e"], offset).map((share) => share.sharePence)), 1234);
	}
});

test("remainderOffset is deterministic, in range and spreads across people", () => {
	assert.equal(remainderOffset("abc", 0), 0);
	assert.equal(remainderOffset("abc", 7), remainderOffset("abc", 7));
	const seen = new Set();
	for (let index = 0; index < 200; index++) {
		const offset = remainderOffset(`expense-${index}`, 5);
		assert.ok(Number.isInteger(offset) && offset >= 0 && offset < 5);
		seen.add(offset);
	}
	assert.equal(seen.size, 5);
});

test("splitEqually rejects bad input", () => {
	assert.throws(() => splitEqually(100, []), RangeError);
	assert.throws(() => splitEqually(100, ["a", "a"]), RangeError);
	assert.throws(() => splitEqually(1.5, ["a"]), RangeError);
	assert.throws(() => splitEqually(-1, ["a"]), RangeError);
});

test("computeBalances nets paid, owed and payments", () => {
	const balances = computeBalances(["alex", "sam", "jo"], [
		{ paidByMemberId: "sam", shares: splitEqually(3000, ["alex", "sam", "jo"]) },
		{ paidByMemberId: "alex", shares: [{ memberId: "jo", sharePence: 500 }] },
	], [
		{ fromMemberId: "jo", toMemberId: "sam", amountPence: 1000 },
	]);
	assert.deepEqual(balances, [
		{ memberId: "alex", paidPence: 500, owedPence: 1000, sentPence: 0, receivedPence: 0, balancePence: -500 },
		{ memberId: "sam", paidPence: 3000, owedPence: 1000, sentPence: 0, receivedPence: 1000, balancePence: 1000 },
		{ memberId: "jo", paidPence: 0, owedPence: 1500, sentPence: 1000, receivedPence: 0, balancePence: -500 },
	]);
	assert.equal(sumPence(balances.map((balance) => balance.balancePence)), 0);
});

test("computeBalances credits only allocated shares and appends unknown members", () => {
	const balances = computeBalances(["a"], [
		{ paidByMemberId: "a", shares: [{ memberId: "b", sharePence: 400 }] }, // e.g. a 1000p expense after someone left
	], []);
	assert.deepEqual(balances.map((balance) => [balance.memberId, balance.balancePence]), [["a", 400], ["b", -400]]);
});

test("settleUp matches largest creditor with largest debtor and zeroes everything", () => {
	const transfers = settleUp([
		{ memberId: "a", balancePence: 5000 },
		{ memberId: "b", balancePence: -3000 },
		{ memberId: "c", balancePence: -1500 },
		{ memberId: "d", balancePence: -500 },
		{ memberId: "e", balancePence: 0 },
	]);
	assert.deepEqual(transfers, [
		{ fromMemberId: "b", toMemberId: "a", amountPence: 3000 },
		{ fromMemberId: "c", toMemberId: "a", amountPence: 1500 },
		{ fromMemberId: "d", toMemberId: "a", amountPence: 500 },
	]);
	assert.deepEqual(settleUp([{ memberId: "a", balancePence: 0 }]), []);
	assert.deepEqual(settleUp([]), []);
});

test("settleUp is deterministic on ties and never produces zero-value transfers", () => {
	const transfers = settleUp([
		{ memberId: "x", balancePence: 100 },
		{ memberId: "y", balancePence: 100 },
		{ memberId: "p", balancePence: -100 },
		{ memberId: "q", balancePence: -100 },
	]);
	assert.deepEqual(transfers, [
		{ fromMemberId: "p", toMemberId: "x", amountPence: 100 },
		{ fromMemberId: "q", toMemberId: "y", amountPence: 100 },
	]);
});

test("settleUp settles random ledgers in at most n - 1 transfers", () => {
	let seed = 42;
	const random = () => {
		seed = (seed * 1103515245 + 12345) % 2147483648;
		return seed / 2147483648;
	};
	for (let round = 0; round < 200; round++) {
		const ids = Array.from({ length: 2 + Math.floor(random() * 12) }, (_, index) => `m${index}`);
		const expenses = Array.from({ length: Math.floor(random() * 10) }, () => {
			const sharers = ids.filter(() => random() < 0.6);
			const people = sharers.length ? sharers : [ids[0]];
			return { paidByMemberId: ids[Math.floor(random() * ids.length)], shares: splitEqually(1 + Math.floor(random() * 50_000), people) };
		});
		const balances = computeBalances(ids, expenses, []);
		assert.equal(sumPence(balances.map((balance) => balance.balancePence)), 0);
		const transfers = settleUp(balances);
		assert.ok(transfers.length <= Math.max(0, ids.length - 1));
		assert.ok(transfers.every((transfer) => Number.isInteger(transfer.amountPence) && transfer.amountPence >= 1));
		const settled = computeBalances(ids, expenses, transfers);
		assert.ok(settled.every((balance) => balance.balancePence === 0), "every balance is zero after the transfers");
	}
});

test("budgetUsage flags near (≥90%) and over (>100%)", () => {
	assert.deepEqual(budgetUsage(4400, 5000), { percent: 88, level: "ok" });
	assert.deepEqual(budgetUsage(4500, 5000), { percent: 90, level: "near" });
	assert.deepEqual(budgetUsage(5000, 5000), { percent: 100, level: "near" });
	assert.deepEqual(budgetUsage(5001, 5000), { percent: 100, level: "over" });
	assert.deepEqual(budgetUsage(7500, 5000), { percent: 150, level: "over" });
	assert.deepEqual(budgetUsage(100, null), { percent: 0, level: "none" });
	assert.deepEqual(budgetUsage(100, 0), { percent: 100, level: "over" });
	assert.deepEqual(budgetUsage(0, 0), { percent: 0, level: "ok" });
});

test("totalsByCategory, perHead and validators", () => {
	assert.deepEqual(totalsByCategory([
		{ category: "drinks", amountPence: 500 },
		{ category: "venue", amountPence: 10_000 },
		{ category: "drinks", amountPence: 250 },
	]), [{ category: "venue", amountPence: 10_000 }, { category: "drinks", amountPence: 750 }]);
	assert.equal(perHead(1000, 3), 333);
	assert.equal(perHead(1001, 2), 501);
	assert.equal(perHead(1000, 0), 0);
	assert.equal(isExpenseCategory("food"), true);
	assert.equal(isExpenseCategory("Food"), false);
	assert.equal(isValidAmountPence(1), true);
	assert.equal(isValidAmountPence(10_000_000), true);
	assert.equal(isValidAmountPence(10_000_001), false);
	assert.equal(isValidAmountPence(0), false);
	assert.equal(isValidAmountPence(12.5), false);
	assert.equal(isValidAmountPence("100"), false);
});
