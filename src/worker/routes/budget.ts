/**
 * Budget & kitty. Mounted at /api/parties/:partyId/budget. All money is integer pence.
 *
 *   GET    /                         everything: expenses + shares, payments, balances, settle-up, totals, plan
 *   POST   /expenses                 member: add an expense (paid by anyone in the party)
 *   PUT    /expenses/:expenseId      the member who added it, or the organiser: replace it
 *   DELETE /expenses/:expenseId      the member who added it, or the organiser
 *   POST   /payments                 payer, payee or organiser: record a settle-up; idempotent per requestId
 *   DELETE /payments/:paymentId      whoever recorded it, either person involved, or the organiser
 *   POST   /plan                     organiser: add a planned line
 *   PUT    /plan/:lineId             organiser: replace a planned line
 *   DELETE /plan/:lineId             organiser
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { formatPence } from "../lib/money.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { MAX_PARTY_MEMBERS, type PartyMemberRow, type PartyRow } from "../lib/parties.ts";
import { getMember, isAdmin, requireAdmin, requireMember, requireParty } from "../lib/party-auth.ts";
import { isValidUuid, requiredText } from "../lib/validation.ts";
import {
	computeBalances, isExpenseCategory, isExpenseSplitMode, isValidAmountPence, MAX_AMOUNT_PENCE, MAX_EXPENSES_PER_PARTY,
	MAX_PAYMENTS_PER_PARTY, MAX_PLAN_LINES_PER_PARTY, perHead, perHeadPeople, remainderOffset, settleUp, splitEqually, sumPence, totalsByCategory,
	type ExpenseCategory, type ExpenseSplitMode, type Share,
} from "../../shared/budget.ts";

export const budgetRoutes = new Hono<AppEnv>();

interface ExpenseRow {
	id: string;
	party_id: string;
	description: string;
	amount_pence: number;
	paid_by_member_id: string;
	category: ExpenseCategory;
	split_mode: ExpenseSplitMode;
	created_by_member_id: string | null;
	created_at: number;
	updated_at: number;
}

interface ShareRow {
	expense_id: string;
	member_id: string;
	share_pence: number;
}

interface PaymentRow {
	id: string;
	from_member_id: string;
	to_member_id: string;
	amount_pence: number;
	created_by_member_id: string | null;
	created_at: number;
}

interface PlanRow {
	id: string;
	label: string;
	estimated_pence: number;
	category: ExpenseCategory;
	created_at: number;
}

interface ExpenseInput {
	description: string;
	amountPence: number;
	category: ExpenseCategory;
	paidByMemberId: string;
	splitMode: ExpenseSplitMode;
	shares: Share[];
}

function toPaymentDto(row: PaymentRow) {
	return {
		id: row.id,
		fromMemberId: row.from_member_id,
		toMemberId: row.to_member_id,
		amountPence: row.amount_pence,
		createdByMemberId: row.created_by_member_id,
		createdAt: row.created_at,
	};
}

const partyIdOf = (c: Context<AppEnv>): string => c.req.param("partyId") ?? "";

interface MemberRsvpRow {
	id: string;
	rsvp: string;
	plus_ones: number;
}

/** Party members in their stable order (join time, then insertion order) — the order equal-split pennies follow. */
async function listMemberIds(db: D1Database, partyId: string): Promise<string[]> {
	const { results } = await db.prepare(
		"SELECT id FROM party_members WHERE party_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?",
	).bind(partyId, MAX_PARTY_MEMBERS).all<Pick<PartyMemberRow, "id">>();
	return results.map((row) => row.id);
}

function parseAmount(value: unknown, label: string): number {
	if (!isValidAmountPence(value)) {
		throw apiError(400, `${label} must be a whole number of pence between 1 and ${MAX_AMOUNT_PENCE.toLocaleString("en-GB")}.`);
	}
	return value;
}

function parseMemberRef(value: unknown, memberIds: ReadonlySet<string>, label: string): string {
	if (!isValidUuid(value)) throw apiError(400, `Choose who ${label}.`);
	const id = value.toLowerCase();
	if (!memberIds.has(id)) throw apiError(400, `The person who ${label} is not part of this party.`);
	return id;
}

/** Validates an expense body against the party's current members and resolves its shares. */
function parseExpense(body: Record<string, unknown>, orderedMemberIds: readonly string[], expenseId: string, currency: string): ExpenseInput {
	rejectUnknownKeys(body, ["description", "amountPence", "category", "paidByMemberId", "splitMode", "memberIds", "shares"]);
	const memberIds = new Set(orderedMemberIds);
	const description = requiredText(body.description, "Description", { max: 100 });
	const amountPence = parseAmount(body.amountPence, "The amount");
	if (!isExpenseCategory(body.category)) throw apiError(400, "Choose a category for the expense.");
	const paidByMemberId = parseMemberRef(body.paidByMemberId, memberIds, "paid");
	if (!isExpenseSplitMode(body.splitMode)) throw apiError(400, "Choose how to split the expense: equal or exact.");

	let shares: Share[];
	if (body.splitMode === "equal") {
		if (body.shares !== undefined) throw apiError(400, "Exact shares are only allowed with an exact split.");
		const chosen = body.memberIds;
		if (!Array.isArray(chosen) || chosen.length === 0) throw apiError(400, "Choose at least one person to split with.");
		if (chosen.length > MAX_PARTY_MEMBERS) throw apiError(400, "Too many people in the split.");
		const picked = new Set<string>();
		for (const value of chosen) {
			if (!isValidUuid(value)) throw apiError(400, "The split contains an invalid person.");
			const id = value.toLowerCase();
			if (!memberIds.has(id)) throw apiError(400, "Everyone in the split must be part of this party.");
			if (picked.has(id)) throw apiError(400, "Each person can only appear once in the split.");
			picked.add(id);
		}
		const sharers = orderedMemberIds.filter((id) => picked.has(id));
		// Rotate who gets remainder pennies by expense, so the earliest joiner does not always pay extra.
		shares = splitEqually(amountPence, sharers, remainderOffset(expenseId, sharers.length));
	} else {
		if (body.memberIds !== undefined) throw apiError(400, "Use shares (not memberIds) for an exact split.");
		const raw = body.shares;
		if (!Array.isArray(raw) || raw.length === 0) throw apiError(400, "Add at least one share for an exact split.");
		if (raw.length > MAX_PARTY_MEMBERS) throw apiError(400, "Too many people in the split.");
		const seen = new Set<string>();
		shares = [];
		for (const item of raw) {
			if (item === null || typeof item !== "object" || Array.isArray(item)) throw apiError(400, "Each share needs a person and an amount.");
			const share = item as Record<string, unknown>;
			rejectUnknownKeys(share, ["memberId", "sharePence"]);
			if (!isValidUuid(share.memberId)) throw apiError(400, "The split contains an invalid person.");
			const memberId = share.memberId.toLowerCase();
			if (!memberIds.has(memberId)) throw apiError(400, "Everyone in the split must be part of this party.");
			if (seen.has(memberId)) throw apiError(400, "Each person can only appear once in the split.");
			seen.add(memberId);
			const sharePence = share.sharePence;
			if (typeof sharePence !== "number" || !Number.isSafeInteger(sharePence) || sharePence < 0 || sharePence > MAX_AMOUNT_PENCE) {
				throw apiError(400, "Each share must be a whole number of pence, zero or more.");
			}
			if (sharePence > 0) shares.push({ memberId, sharePence });
		}
		const total = sumPence(shares.map((share) => share.sharePence));
		if (total !== amountPence) {
			throw apiError(400, `The shares add up to ${formatPence(total, currency)} but the expense is ${formatPence(amountPence, currency)}. They must match exactly.`);
		}
		const order = new Map(orderedMemberIds.map((id, index) => [id, index]));
		shares.sort((first, second) => (order.get(first.memberId) ?? 0) - (order.get(second.memberId) ?? 0));
	}
	return { description, amountPence, category: body.category, paidByMemberId, splitMode: body.splitMode, shares };
}

function insertShareStatements(db: D1Database, expenseId: string, shares: readonly Share[]): D1PreparedStatement[] {
	// Guarded by EXISTS so a refused (over-the-cap) expense insert does not fail the whole batch.
	return shares.map((share) => db.prepare(
		"INSERT INTO expense_shares (expense_id, member_id, share_pence) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)",
	).bind(expenseId, share.memberId, share.sharePence, expenseId));
}

async function runBatch(db: D1Database, statements: D1PreparedStatement[]): Promise<D1Result[]> {
	try {
		return await db.batch(statements);
	} catch (error) {
		// A foreign key failure means someone in the expense or payment left the party a moment ago.
		if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
			throw apiError(409, "Someone in this expense or payment just left the party. Refresh and try again.");
		}
		throw error;
	}
}

function parseUuidParam(value: string | undefined, label: string): string {
	if (!isValidUuid(value)) throw apiError(400, `The ${label} id is invalid.`);
	return value.toLowerCase();
}

/** Loads an expense and checks the caller may change it (its creator or the organiser). */
async function requireEditableExpense(c: Context<AppEnv>): Promise<{ party: PartyRow; expense: ExpenseRow }> {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const expenseId = parseUuidParam(c.req.param("expenseId"), "expense");
	const expense = await db.prepare("SELECT * FROM expenses WHERE id = ? AND party_id = ?").bind(expenseId, party.id).first<ExpenseRow>();
	if (!expense) throw apiError(404, "That expense could not be found.");
	if (await isAdmin(c, party)) return { party, expense };
	const member = await getMember(c, party.id);
	if (!member) throw apiError(403, "Join this party first.");
	if (expense.created_by_member_id !== member.id) throw apiError(403, "Only the person who added this expense, or the organiser, can change it.");
	return { party, expense };
}

budgetRoutes.get("/", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	await requireMember(c, party.id);
	// One batch = one consistent snapshot (separate reads could see an expense without its shares).
	const [memberRows, expenses, shares, payments, plan] = await db.batch<unknown>([
		db.prepare("SELECT id, rsvp, plus_ones FROM party_members WHERE party_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?")
			.bind(party.id, MAX_PARTY_MEMBERS),
		db.prepare("SELECT * FROM expenses WHERE party_id = ? ORDER BY created_at DESC, id ASC LIMIT ?")
			.bind(party.id, MAX_EXPENSES_PER_PARTY),
		db.prepare(`SELECT s.expense_id, s.member_id, s.share_pence FROM expense_shares s
			JOIN expenses e ON e.id = s.expense_id JOIN party_members m ON m.id = s.member_id
			WHERE e.party_id = ? ORDER BY m.created_at ASC, m.rowid ASC`).bind(party.id),
		db.prepare("SELECT * FROM payments WHERE party_id = ? ORDER BY created_at DESC, id ASC LIMIT ?")
			.bind(party.id, MAX_PAYMENTS_PER_PARTY),
		db.prepare("SELECT * FROM budget_plan WHERE party_id = ? ORDER BY created_at ASC, id ASC LIMIT ?")
			.bind(party.id, MAX_PLAN_LINES_PER_PARTY),
	]) as [D1Result<MemberRsvpRow>, D1Result<ExpenseRow>, D1Result<ShareRow>, D1Result<PaymentRow>, D1Result<PlanRow>];
	const memberIds = memberRows.results.map((row) => row.id);

	const sharesByExpense = new Map<string, Share[]>();
	for (const row of shares.results) {
		const list = sharesByExpense.get(row.expense_id) ?? [];
		list.push({ memberId: row.member_id, sharePence: row.share_pence });
		sharesByExpense.set(row.expense_id, list);
	}
	const expenseDtos = expenses.results.map((row) => {
		const expenseShares = sharesByExpense.get(row.id) ?? [];
		return {
			id: row.id,
			description: row.description,
			amountPence: row.amount_pence,
			category: row.category,
			splitMode: row.split_mode,
			paidByMemberId: row.paid_by_member_id,
			createdByMemberId: row.created_by_member_id,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			shares: expenseShares,
			/** Pence no longer assigned to anyone because a sharer left the party. Edit the expense to re-split. */
			unallocatedPence: row.amount_pence - sumPence(expenseShares.map((share) => share.sharePence)),
		};
	});
	const paymentDtos = payments.results.map(toPaymentDto);
	const balances = computeBalances(memberIds, expenseDtos, paymentDtos);
	const spentPence = sumPence(expenseDtos.map((expense) => expense.amountPence));
	// Per head follows the Guests & RSVP headcount, so the Budget and Guests tabs agree.
	const headcount = perHeadPeople(memberRows.results.map((row) => ({ rsvp: row.rsvp, plusOnes: row.plus_ones })));

	noStore(c);
	return c.json({
		currency: party.currency,
		budgetPerHeadPence: party.budget_per_head_pence,
		memberCount: memberIds.length,
		/** Members whose RSVP is "no": left out of new equal splits by default. */
		declinedMemberIds: memberRows.results.filter((row) => row.rsvp === "no").map((row) => row.id),
		expenses: expenseDtos,
		payments: paymentDtos,
		balances,
		settleUp: settleUp(balances),
		totals: {
			spentPence,
			perHeadPence: perHead(spentPence, headcount.people),
			/** Who perHeadPence divides by (see perHeadPeople in src/shared/budget.ts). */
			perHeadPeople: headcount.people,
			perHeadBasis: headcount.basis,
			plannedPence: sumPence(plan.results.map((line) => line.estimated_pence)),
			byCategory: totalsByCategory(expenseDtos),
		},
		plan: plan.results.map((row) => ({ id: row.id, label: row.label, estimatedPence: row.estimated_pence, category: row.category })),
		limits: { expenses: MAX_EXPENSES_PER_PARTY, payments: MAX_PAYMENTS_PER_PARTY, planLines: MAX_PLAN_LINES_PER_PARTY },
	});
});

budgetRoutes.post("/expenses", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const member = await requireMember(c, party.id);
	const body = await readJsonObject(c, { maxBytes: 32_768, invalidMessage: "The expense must be sent as JSON." });
	const id = crypto.randomUUID();
	const input = parseExpense(body, await listMemberIds(db, member.party_id), id, party.currency);
	const now = Date.now();
	const [inserted] = await runBatch(db, [
		db.prepare(`INSERT INTO expenses (id, party_id, description, amount_pence, paid_by_member_id, category, split_mode,
			created_by_member_id, created_at, updated_at)
			SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM expenses WHERE party_id = ?) < ?`).bind(
			id, member.party_id, input.description, input.amountPence, input.paidByMemberId, input.category, input.splitMode,
			member.id, now, now, member.party_id, MAX_EXPENSES_PER_PARTY,
		),
		...insertShareStatements(db, id, input.shares),
	]);
	if (inserted.meta.changes === 0) throw apiError(409, `This party has reached ${MAX_EXPENSES_PER_PARTY} expenses. Remove some old ones first.`);
	noStore(c);
	return c.json({ expense: { id, ...input, createdByMemberId: member.id, createdAt: now, updatedAt: now } }, 201);
});

budgetRoutes.put("/expenses/:expenseId", async (c) => {
	const db = requireDb(c);
	const { party, expense } = await requireEditableExpense(c);
	const body = await readJsonObject(c, { maxBytes: 32_768, invalidMessage: "The expense must be sent as JSON." });
	const input = parseExpense(body, await listMemberIds(db, party.id), expense.id, party.currency);
	const now = Date.now();
	const [updated] = await runBatch(db, [
		db.prepare(`UPDATE expenses SET description = ?, amount_pence = ?, paid_by_member_id = ?, category = ?, split_mode = ?,
			updated_at = ? WHERE id = ? AND party_id = ?`).bind(
			input.description, input.amountPence, input.paidByMemberId, input.category, input.splitMode, now, expense.id, party.id,
		),
		db.prepare("DELETE FROM expense_shares WHERE expense_id = ?").bind(expense.id),
		...insertShareStatements(db, expense.id, input.shares),
	]);
	if (updated.meta.changes === 0) throw apiError(404, "That expense could not be found.");
	noStore(c);
	return c.json({
		expense: { id: expense.id, ...input, createdByMemberId: expense.created_by_member_id, createdAt: expense.created_at, updatedAt: now },
	});
});

budgetRoutes.delete("/expenses/:expenseId", async (c) => {
	const { party, expense } = await requireEditableExpense(c);
	await requireDb(c).prepare("DELETE FROM expenses WHERE id = ? AND party_id = ?").bind(expense.id, party.id).run();
	return c.json({ ok: true });
});

budgetRoutes.post("/payments", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const [admin, member] = await Promise.all([isAdmin(c, party), getMember(c, party.id)]);
	if (!admin && !member) throw apiError(403, "Join this party first.");
	const body = await readJsonObject(c, { maxBytes: 2048, invalidMessage: "The payment must be sent as JSON." });
	rejectUnknownKeys(body, ["fromMemberId", "toMemberId", "amountPence", "requestId"]);
	const memberIds = new Set(await listMemberIds(db, party.id));
	const fromMemberId = parseMemberRef(body.fromMemberId, memberIds, "paid");
	const toMemberId = parseMemberRef(body.toMemberId, memberIds, "was paid");
	if (fromMemberId === toMemberId) throw apiError(400, "Someone cannot pay themselves.");
	if (!admin && member?.id !== fromMemberId && member?.id !== toMemberId) {
		throw apiError(403, "Only the two people involved, or the organiser, can record this payment.");
	}
	const amountPence = parseAmount(body.amountPence, "The payment");
	let requestId: string | null = null;
	if (body.requestId !== undefined && body.requestId !== null) {
		if (!isValidUuid(body.requestId)) throw apiError(400, "The payment request id is invalid.");
		requestId = body.requestId.toLowerCase();
	}

	const id = crypto.randomUUID();
	const now = Date.now();
	const createdBy = member?.id ?? null;
	const [inserted] = await runBatch(db, [
		// ON CONFLICT makes a repeated requestId (double tap, or both people tapping) a no-op.
		db.prepare(`INSERT INTO payments (id, party_id, from_member_id, to_member_id, amount_pence, created_by_member_id, request_id, created_at)
			SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM payments WHERE party_id = ?) < ?
			ON CONFLICT (party_id, request_id) DO NOTHING`).bind(
			id, party.id, fromMemberId, toMemberId, amountPence, createdBy, requestId, now, party.id, MAX_PAYMENTS_PER_PARTY,
		),
	]);
	noStore(c);
	if (inserted.meta.changes === 0) {
		const existing = requestId
			? await db.prepare("SELECT * FROM payments WHERE party_id = ? AND request_id = ?").bind(party.id, requestId).first<PaymentRow>()
			: null;
		if (!existing) throw apiError(409, `This party has reached ${MAX_PAYMENTS_PER_PARTY} recorded payments.`);
		if (existing.from_member_id !== fromMemberId || existing.to_member_id !== toMemberId || existing.amount_pence !== amountPence) {
			throw apiError(409, "That payment request was already used for a different payment.");
		}
		return c.json({ payment: toPaymentDto(existing), alreadyRecorded: true }, 200);
	}
	return c.json({
		payment: toPaymentDto({ id, from_member_id: fromMemberId, to_member_id: toMemberId, amount_pence: amountPence, created_by_member_id: createdBy, created_at: now }),
		alreadyRecorded: false,
	}, 201);
});

budgetRoutes.delete("/payments/:paymentId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const paymentId = parseUuidParam(c.req.param("paymentId"), "payment");
	const payment = await db.prepare("SELECT * FROM payments WHERE id = ? AND party_id = ?").bind(paymentId, party.id).first<PaymentRow>();
	if (!payment) throw apiError(404, "That payment could not be found.");
	if (!(await isAdmin(c, party))) {
		const member = await getMember(c, party.id);
		if (!member) throw apiError(403, "Join this party first.");
		if (![payment.created_by_member_id, payment.from_member_id, payment.to_member_id].includes(member.id)) {
			throw apiError(403, "Only the people involved, whoever recorded it, or the organiser can undo this payment.");
		}
	}
	await db.prepare("DELETE FROM payments WHERE id = ? AND party_id = ?").bind(payment.id, party.id).run();
	return c.json({ ok: true });
});

function parsePlanLine(body: Record<string, unknown>): { label: string; estimatedPence: number; category: ExpenseCategory } {
	rejectUnknownKeys(body, ["label", "estimatedPence", "category"]);
	const label = requiredText(body.label, "Label", { max: 80 });
	const estimatedPence = body.estimatedPence;
	if (typeof estimatedPence !== "number" || !Number.isSafeInteger(estimatedPence) || estimatedPence < 0 || estimatedPence > MAX_AMOUNT_PENCE) {
		throw apiError(400, `The estimate must be a whole number of pence between 0 and ${MAX_AMOUNT_PENCE.toLocaleString("en-GB")}.`);
	}
	if (!isExpenseCategory(body.category)) throw apiError(400, "Choose a category for the plan line.");
	return { label, estimatedPence, category: body.category };
}

budgetRoutes.post("/plan", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const line = parsePlanLine(await readJsonObject(c, { maxBytes: 2048, invalidMessage: "The plan line must be sent as JSON." }));
	const id = crypto.randomUUID();
	const inserted = await db.prepare(`INSERT INTO budget_plan (id, party_id, label, estimated_pence, category, created_at)
		SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM budget_plan WHERE party_id = ?) < ?`).bind(
		id, party.id, line.label, line.estimatedPence, line.category, Date.now(), party.id, MAX_PLAN_LINES_PER_PARTY,
	).run();
	if (inserted.meta.changes === 0) throw apiError(409, `The plan can have up to ${MAX_PLAN_LINES_PER_PARTY} lines.`);
	noStore(c);
	return c.json({ line: { id, ...line } }, 201);
});

budgetRoutes.put("/plan/:lineId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const lineId = parseUuidParam(c.req.param("lineId"), "plan line");
	const line = parsePlanLine(await readJsonObject(c, { maxBytes: 2048, invalidMessage: "The plan line must be sent as JSON." }));
	const updated = await db.prepare("UPDATE budget_plan SET label = ?, estimated_pence = ?, category = ? WHERE id = ? AND party_id = ?")
		.bind(line.label, line.estimatedPence, line.category, lineId, party.id).run();
	if (updated.meta.changes === 0) throw apiError(404, "That plan line could not be found.");
	noStore(c);
	return c.json({ line: { id: lineId, ...line } });
});

budgetRoutes.delete("/plan/:lineId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const lineId = parseUuidParam(c.req.param("lineId"), "plan line");
	const deleted = await db.prepare("DELETE FROM budget_plan WHERE id = ? AND party_id = ?").bind(lineId, party.id).run();
	if (deleted.meta.changes === 0) throw apiError(404, "That plan line could not be found.");
	return c.json({ ok: true });
});
