/**
 * Budget & kitty maths, shared by the Worker and the client. Everything is integer minor units
 * ("pence") — never floats — so splits, balances and settle-ups always add up exactly.
 */

export const EXPENSE_CATEGORIES = ["venue", "food", "drinks", "activity", "deposit", "gifts", "transport", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_SPLIT_MODES = ["equal", "exact"] as const;
export type ExpenseSplitMode = (typeof EXPENSE_SPLIT_MODES)[number];

export const categoryLabels: Record<ExpenseCategory, string> = {
	venue: "Venue",
	food: "Food",
	drinks: "Drinks",
	activity: "Activity",
	deposit: "Deposit",
	gifts: "Gifts",
	transport: "Transport",
	other: "Other",
};

export const categoryEmoji: Record<ExpenseCategory, string> = {
	venue: "🏛️",
	food: "🍽️",
	drinks: "🍷",
	activity: "🎳",
	deposit: "🔖",
	gifts: "🎁",
	transport: "🚕",
	other: "✨",
};

/** Largest single expense, payment or plan line: £100,000.00. */
export const MAX_AMOUNT_PENCE = 10_000_000;
export const MAX_EXPENSES_PER_PARTY = 300;
export const MAX_PAYMENTS_PER_PARTY = 500;
export const MAX_PLAN_LINES_PER_PARTY = 40;

export function isExpenseCategory(value: unknown): value is ExpenseCategory {
	return typeof value === "string" && (EXPENSE_CATEGORIES as readonly string[]).includes(value);
}

export function isExpenseSplitMode(value: unknown): value is ExpenseSplitMode {
	return typeof value === "string" && (EXPENSE_SPLIT_MODES as readonly string[]).includes(value);
}

/** A whole, positive number of pence no larger than {@link MAX_AMOUNT_PENCE}. */
export function isValidAmountPence(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= MAX_AMOUNT_PENCE;
}

export interface Share {
	memberId: string;
	sharePence: number;
}

/**
 * Splits `amountPence` equally between `memberIds` (already in a stable order). Everyone gets
 * floor(amount / n); the remainder r < n is handed out one penny each to r consecutive members
 * starting at index `offset` (wrapping round), so the same person does not always pay the extra.
 * The result is returned in `memberIds` order and always sums exactly to `amountPence`.
 */
export function splitEqually(amountPence: number, memberIds: readonly string[], offset = 0): Share[] {
	if (!Number.isSafeInteger(amountPence) || amountPence < 0) throw new RangeError("amountPence must be a non-negative integer.");
	if (memberIds.length === 0) throw new RangeError("Split between at least one person.");
	if (new Set(memberIds).size !== memberIds.length) throw new RangeError("Each person can only appear once in a split.");
	const base = Math.floor(amountPence / memberIds.length);
	const remainder = amountPence - base * memberIds.length;
	const count = memberIds.length;
	const start = ((Math.trunc(offset) % count) + count) % count;
	return memberIds.map((memberId, index) => ({
		memberId,
		sharePence: base + ((index - start + count) % count < remainder ? 1 : 0),
	}));
}

/**
 * A deterministic start index in [0, people) derived from `seed` (an expense id), used to rotate which
 * people get remainder pennies. 32-bit FNV-1a; returns 0 for no people.
 */
export function remainderOffset(seed: string, people: number): number {
	if (people <= 0) return 0;
	let hash = 0x811c9dc5;
	for (let index = 0; index < seed.length; index++) {
		hash ^= seed.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash % people;
}

export function sumPence(values: Iterable<number>): number {
	let total = 0;
	for (const value of values) total += value;
	return total;
}

export interface BalanceExpense {
	paidByMemberId: string;
	shares: readonly Share[];
}

export interface BalancePayment {
	fromMemberId: string;
	toMemberId: string;
	amountPence: number;
}

export interface MemberBalance {
	memberId: string;
	/** What this person put in for the group (credited only for shares still allocated). */
	paidPence: number;
	/** This person's share of all expenses. */
	owedPence: number;
	/** Settle-up money handed over by this person. */
	sentPence: number;
	/** Settle-up money this person received. */
	receivedPence: number;
	/** paid − owed + sent − received. Positive: the group owes them. Negative: they owe the group. */
	balancePence: number;
}

/**
 * Net balances. `memberIds` sets the output order; anyone else referenced by an expense or payment is
 * appended. A payer is credited with the sum of the expense's shares (not the headline amount), so
 * balances always sum to zero even if a share was lost when someone left.
 */
export function computeBalances(
	memberIds: readonly string[],
	expenses: readonly BalanceExpense[],
	payments: readonly BalancePayment[],
): MemberBalance[] {
	const balances = new Map<string, MemberBalance>();
	const entry = (memberId: string): MemberBalance => {
		let balance = balances.get(memberId);
		if (!balance) {
			balance = { memberId, paidPence: 0, owedPence: 0, sentPence: 0, receivedPence: 0, balancePence: 0 };
			balances.set(memberId, balance);
		}
		return balance;
	};
	for (const memberId of memberIds) entry(memberId);
	for (const expense of expenses) {
		const payer = entry(expense.paidByMemberId);
		for (const share of expense.shares) {
			payer.paidPence += share.sharePence;
			entry(share.memberId).owedPence += share.sharePence;
		}
	}
	for (const payment of payments) {
		entry(payment.fromMemberId).sentPence += payment.amountPence;
		entry(payment.toMemberId).receivedPence += payment.amountPence;
	}
	for (const balance of balances.values()) {
		balance.balancePence = balance.paidPence - balance.owedPence + balance.sentPence - balance.receivedPence;
	}
	return [...balances.values()];
}

export interface Transfer {
	fromMemberId: string;
	toMemberId: string;
	amountPence: number;
}

/**
 * Suggested settle-up: repeatedly matches the largest creditor with the largest debtor (ties broken by
 * the input order, so results are deterministic) and moves the smaller of the two amounts. Produces at
 * most n − 1 transfers, each ≥ 1p, which together zero every balance. If the balances do not sum to
 * zero (they always should), only the overlapping amount is settled.
 */
export function settleUp(balances: readonly Pick<MemberBalance, "memberId" | "balancePence">[]): Transfer[] {
	const people = balances.map((balance, order) => ({ memberId: balance.memberId, amount: balance.balancePence, order }));
	const creditors = people.filter((person) => person.amount > 0);
	const debtors = people.filter((person) => person.amount < 0).map((person) => ({ ...person, amount: -person.amount }));
	const largestFirst = (first: { amount: number; order: number }, second: { amount: number; order: number }) =>
		second.amount - first.amount || first.order - second.order;
	const transfers: Transfer[] = [];
	while (creditors.length > 0 && debtors.length > 0) {
		creditors.sort(largestFirst);
		debtors.sort(largestFirst);
		const creditor = creditors[0];
		const debtor = debtors[0];
		const amountPence = Math.min(creditor.amount, debtor.amount);
		transfers.push({ fromMemberId: debtor.memberId, toMemberId: creditor.memberId, amountPence });
		creditor.amount -= amountPence;
		debtor.amount -= amountPence;
		if (creditor.amount === 0) creditors.shift();
		if (debtor.amount === 0) debtors.shift();
	}
	return transfers;
}

/** Spend per category, in {@link EXPENSE_CATEGORIES} order, omitting empty categories. */
export function totalsByCategory(
	items: readonly { category: ExpenseCategory; amountPence: number }[],
): { category: ExpenseCategory; amountPence: number }[] {
	const totals = new Map<ExpenseCategory, number>();
	for (const item of items) totals.set(item.category, (totals.get(item.category) ?? 0) + item.amountPence);
	return EXPENSE_CATEGORIES.filter((category) => (totals.get(category) ?? 0) > 0)
		.map((category) => ({ category, amountPence: totals.get(category) ?? 0 }));
}

export type BudgetLevel = "none" | "ok" | "near" | "over";

/**
 * How actual spend per head compares with the budget per head: "near" from 90%, "over" above 100%.
 * `percent` is a whole number (may exceed 100); "none" when no budget is set.
 */
export function budgetUsage(actualPence: number, budgetPence: number | null): { percent: number; level: BudgetLevel } {
	if (budgetPence === null) return { percent: 0, level: "none" };
	if (budgetPence <= 0) return actualPence > 0 ? { percent: 100, level: "over" } : { percent: 0, level: "ok" };
	const percent = Math.floor((actualPence * 100) / budgetPence);
	const level = actualPence > budgetPence ? "over" : actualPence * 10 >= budgetPence * 9 ? "near" : "ok";
	return { percent, level };
}

/**
 * Who "per head" divides by:
 * - "coming": the Guests & RSVP headcount (RSVP yes plus their plus-ones), the same figure the Guests tab shows;
 * - "notDeclined": nobody has said yes yet, so everyone who hasn't said no (pending, maybe, yes);
 * - "members": everyone has said no (or there are no RSVPs at all), so every member.
 */
export type PerHeadBasis = "coming" | "notDeclined" | "members";

export function perHeadPeople(members: readonly { rsvp: string; plusOnes: number }[]): { people: number; basis: PerHeadBasis } {
	const coming = members.reduce((total, member) => total + (member.rsvp === "yes" ? 1 + member.plusOnes : 0), 0);
	if (coming > 0) return { people: coming, basis: "coming" };
	const notDeclined = members.filter((member) => member.rsvp !== "no").length;
	if (notDeclined > 0) return { people: notDeclined, basis: "notDeclined" };
	return { people: members.length, basis: "members" };
}

/** "per person coming" / "per person invited" / "per head", for labels next to the per-head figure. */
export function perHeadLabel(basis: PerHeadBasis): string {
	return basis === "coming" ? "per person coming" : basis === "notDeclined" ? "per person invited" : "per head";
}

/** "across 12 people coming (RSVP yes + plus-ones)" style explanation of the divisor. */
export function perHeadBasisText(people: number, basis: PerHeadBasis): string {
	const noun = people === 1 ? "person" : "people";
	if (basis === "coming") return `across ${people} ${noun} coming (RSVP yes + plus-ones)`;
	if (basis === "notDeclined") return `across ${people} ${noun} who haven’t said no (no RSVP yeses yet)`;
	return `across ${people} ${noun}`;
}

/** Integer division rounded half-up, for "per head" figures. Returns 0 for no people. */
export function perHead(totalPence: number, people: number): number {
	if (people <= 0) return 0;
	return Math.floor((totalPence * 2 + people) / (people * 2));
}
