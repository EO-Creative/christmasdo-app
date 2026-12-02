/**
 * Office awards. Mounted at /api/parties/:partyId/awards.
 *
 *   GET    /                               state for the caller (member): phase, categories, my votes
 *   POST   /categories                     add a category (member, setup phase)
 *   PATCH  /categories/:categoryId         edit (organiser or the person who added it, setup phase)
 *   DELETE /categories/:categoryId         remove (organiser or the person who added it, setup phase)
 *   POST   /starter-pack                   add the starter categories that are missing (organiser, setup)
 *   PUT    /order                          reorder categories for the reveal (organiser)
 *   PUT    /phase                          setup -> voting, voting -> setup (clears votes), voting -> revealed (organiser)
 *   PUT    /categories/:categoryId/vote    cast or change my vote (member, voting phase)
 *   DELETE /categories/:categoryId/vote    withdraw my vote (member, voting phase)
 *
 * Votes are secret. Responses only ever include the caller's own vote and the number of voters per
 * category. Revealing is final: winners are tallied once, frozen into `award_results` and served from
 * there, so nobody (not even the organiser) can peek and reopen voting, and later membership changes
 * cannot alter results. Every phase rule is enforced inside the write itself (conditional SQL), so
 * concurrent requests cannot slip past a check. Every mutation responds with the full state.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getMember, isAdmin, requireAdmin, requireMember, requireParty } from "../lib/party-auth.ts";
import type { PartyMemberRow, PartyRow } from "../lib/parties.ts";
import { isRecord, isValidUuid, optionalText, requiredText } from "../lib/validation.ts";
import {
	AWARD_DESCRIPTION_MAX, AWARD_TITLE_MAX, DEFAULT_AWARD_EMOJI, MAX_AWARD_CATEGORIES, STARTER_AWARDS,
	isAwardsPhase, isValidAwardEmoji, tallyAwards, type AwardsPhase,
} from "../../shared/awards.ts";

export const awardRoutes = new Hono<AppEnv>();

type AwardsContext = Context<AppEnv>;

interface CategoryRow {
	id: string;
	party_id: string;
	title: string;
	description: string | null;
	emoji: string;
	position: number;
	created_by_member_id: string | null;
	created_at: number;
}

export interface AwardWinnerDto {
	memberId: string;
	name: string;
	votes: number;
}

export interface AwardResultDto {
	winners: AwardWinnerDto[];
	totalVotes: number;
}

export interface AwardCategoryDto {
	id: string;
	title: string;
	description: string | null;
	emoji: string;
	position: number;
	createdByMemberId: string | null;
	/** How many people have voted in this category (never who for). */
	voterCount: number;
	/** The caller's nominee in this category, or null. */
	myVote: string | null;
	/** Only once the awards are revealed. */
	result: AwardResultDto | null;
}

export interface AwardsStateDto {
	phase: AwardsPhase;
	maxCategories: number;
	categories: AwardCategoryDto[];
}

const partyIdOf = (c: AwardsContext): string => c.req.param("partyId") ?? "";

/** SQL fragment: true while the party's awards are in `phase` (a missing row means setup). Binds party id. */
const inPhase = (phase: AwardsPhase) => phase === "setup"
	? "NOT EXISTS (SELECT 1 FROM awards_state WHERE party_id = ? AND phase <> 'setup')"
	: `EXISTS (SELECT 1 FROM awards_state WHERE party_id = ? AND phase = '${phase}')`;

const setupOnly = "Awards can only be changed while they are being set up.";
const votingClosed = "Voting is not open right now.";
const duplicateTitle = "There is already an award with that title.";

async function loadPhase(db: D1Database, partyId: string): Promise<AwardsPhase> {
	const phase = await db.prepare("SELECT phase FROM awards_state WHERE party_id = ?").bind(partyId).first<string>("phase");
	return isAwardsPhase(phase) ? phase : "setup";
}

function isUniqueViolation(error: unknown): boolean {
	return error instanceof Error && /UNIQUE constraint failed/i.test(error.message);
}

function parseWinners(json: string): AwardWinnerDto[] {
	try {
		const value: unknown = JSON.parse(json);
		if (!Array.isArray(value)) return [];
		return value.filter(isRecord).flatMap((winner) => typeof winner.memberId === "string" && typeof winner.name === "string" && typeof winner.votes === "number"
			? [{ memberId: winner.memberId, name: winner.name, votes: winner.votes }]
			: []);
	} catch {
		return [];
	}
}

/**
 * Tallies the current votes for any of the party's categories that have no frozen result yet and
 * stores them (INSERT OR IGNORE, so a result is written once and never changes). Called right after
 * the reveal, and again on reads in case that first write was interrupted.
 */
async function freezeResults(db: D1Database, partyId: string, categoryIds: readonly string[]): Promise<void> {
	if (categoryIds.length === 0) return;
	const [votes, members] = await Promise.all([
		db.prepare(`SELECT v.category_id AS categoryId, v.nominee_member_id AS nomineeId FROM award_votes v
			JOIN award_categories c ON c.id = v.category_id WHERE c.party_id = ?`)
			.bind(partyId).all<{ categoryId: string; nomineeId: string }>(),
		db.prepare("SELECT id, name FROM party_members WHERE party_id = ? ORDER BY created_at ASC, rowid ASC")
			.bind(partyId).all<Pick<PartyMemberRow, "id" | "name">>(),
	]);
	const names = new Map(members.results.map((member) => [member.id, member.name]));
	const tallies = tallyAwards(categoryIds, votes.results, members.results.map((member) => member.id));
	const now = Date.now();
	await db.batch([...tallies].map(([categoryId, tally]) => db.prepare(`
		INSERT OR IGNORE INTO award_results (category_id, party_id, winners, total_votes, created_at) VALUES (?, ?, ?, ?, ?)
	`).bind(categoryId, partyId, JSON.stringify(tally.winners.map((winner) => ({
		memberId: winner.nomineeId, name: names.get(winner.nomineeId) ?? "", votes: winner.votes,
	}))), tally.totalVotes, now)));
}

async function loadResults(db: D1Database, partyId: string, categoryIds: readonly string[]): Promise<Map<string, AwardResultDto>> {
	const read = async () => (await db.prepare("SELECT category_id, winners, total_votes FROM award_results WHERE party_id = ?")
		.bind(partyId).all<{ category_id: string; winners: string; total_votes: number }>()).results;
	let rows = await read();
	const missing = categoryIds.filter((id) => !rows.some((row) => row.category_id === id));
	if (missing.length > 0) {
		await freezeResults(db, partyId, missing);
		rows = await read();
	}
	return new Map(rows.map((row) => [row.category_id, { winners: parseWinners(row.winners), totalVotes: Number(row.total_votes) }]));
}

async function loadState(db: D1Database, partyId: string, memberId: string | null): Promise<AwardsStateDto> {
	// No LIMITs: categories are capped on insert, so every row is always returned.
	const [phase, categories, counts, mine] = await Promise.all([
		loadPhase(db, partyId),
		db.prepare(`SELECT id, party_id, title, description, emoji, position, created_by_member_id, created_at
			FROM award_categories WHERE party_id = ? ORDER BY position ASC, created_at ASC, id ASC`)
			.bind(partyId).all<CategoryRow>(),
		db.prepare(`SELECT v.category_id AS categoryId, COUNT(*) AS voters FROM award_votes v
			JOIN award_categories c ON c.id = v.category_id WHERE c.party_id = ? GROUP BY v.category_id`)
			.bind(partyId).all<{ categoryId: string; voters: number }>(),
		memberId
			? db.prepare(`SELECT v.category_id AS categoryId, v.nominee_member_id AS nomineeId FROM award_votes v
				JOIN award_categories c ON c.id = v.category_id WHERE c.party_id = ? AND v.voter_member_id = ?`)
				.bind(partyId, memberId).all<{ categoryId: string; nomineeId: string }>()
			: Promise.resolve({ results: [] as { categoryId: string; nomineeId: string }[] }),
	]);
	const voterCounts = new Map(counts.results.map((row) => [row.categoryId, Number(row.voters)]));
	const myVotes = new Map(mine.results.map((row) => [row.categoryId, row.nomineeId]));
	const results = phase === "revealed" ? await loadResults(db, partyId, categories.results.map((row) => row.id)) : undefined;

	return {
		phase,
		maxCategories: MAX_AWARD_CATEGORIES,
		categories: categories.results.map((row) => ({
			id: row.id,
			title: row.title,
			description: row.description,
			emoji: row.emoji,
			position: row.position,
			createdByMemberId: row.created_by_member_id,
			voterCount: voterCounts.get(row.id) ?? 0,
			myVote: myVotes.get(row.id) ?? null,
			result: results?.get(row.id) ?? null,
		})),
	};
}

/** Responds with the full awards state for the caller (who may be an organiser who has not joined). */
async function respondWithState(c: AwardsContext, partyId: string, status: 200 | 201 = 200) {
	const member = await getMember(c, partyId);
	const awards = await loadState(requireDb(c), partyId, member?.id ?? null);
	noStore(c);
	return c.json({ awards }, status);
}

function parseEmoji(value: unknown): string {
	if (value === undefined || value === null || value === "") return DEFAULT_AWARD_EMOJI;
	if (!isValidAwardEmoji(value)) throw apiError(400, "Choose a single emoji for the award.");
	return value;
}

const parseTitle = (value: unknown) => requiredText(value, "Award title", { max: AWARD_TITLE_MAX });
const parseDescription = (value: unknown) => optionalText(value, "Description", { max: AWARD_DESCRIPTION_MAX });

function requireCategoryId(c: AwardsContext): string {
	const categoryId = c.req.param("categoryId");
	if (!isValidUuid(categoryId)) throw apiError(400, "The award id is invalid.");
	return categoryId.toLowerCase();
}

async function requireCategory(db: D1Database, partyId: string, categoryId: string): Promise<CategoryRow> {
	const row = await db.prepare(`SELECT id, party_id, title, description, emoji, position, created_by_member_id, created_at
		FROM award_categories WHERE id = ? AND party_id = ?`).bind(categoryId, partyId).first<CategoryRow>();
	if (!row) throw apiError(404, "That award could not be found.");
	return row;
}

/** The organiser, or the member who added the category, may edit or remove it. */
async function requireCategoryEditor(c: AwardsContext, party: PartyRow, category: CategoryRow): Promise<void> {
	if (await isAdmin(c, party)) return;
	const member = await getMember(c, party.id);
	if (!member) throw apiError(403, "Join this party first.");
	if (category.created_by_member_id !== member.id) throw apiError(403, "Only the organiser or the person who suggested this award can change it.");
}

/** Conditional insert of one category at the end of the list: setup phase, under the cap, title unused. */
function insertCategory(db: D1Database, partyId: string, award: { title: string; description: string | null; emoji: string }, memberId: string | null, now: number) {
	return db.prepare(`
		INSERT INTO award_categories (id, party_id, title, description, emoji, position, created_by_member_id, created_at)
		SELECT ?, ?, ?, ?, ?, COALESCE((SELECT MAX(position) + 1 FROM award_categories WHERE party_id = ?), 0), ?, ?
		WHERE (SELECT COUNT(*) FROM award_categories WHERE party_id = ?) < ?
			AND NOT EXISTS (SELECT 1 FROM award_categories WHERE party_id = ? AND lower(title) = lower(?))
			AND ${inPhase("setup")}
	`).bind(crypto.randomUUID(), partyId, award.title, award.description, award.emoji, partyId, memberId, now,
		partyId, MAX_AWARD_CATEGORIES, partyId, award.title, partyId);
}

awardRoutes.get("/", async (c) => {
	const member = await requireMember(c, partyIdOf(c));
	const awards = await loadState(requireDb(c), member.party_id, member.id);
	noStore(c);
	return c.json({ awards });
});

awardRoutes.post("/categories", async (c) => {
	const db = requireDb(c);
	const member = await requireMember(c, partyIdOf(c));
	const body = await readJsonObject(c, { maxBytes: 4096 });
	rejectUnknownKeys(body, ["title", "description", "emoji"]);
	const award = { title: parseTitle(body.title), description: parseDescription(body.description), emoji: parseEmoji(body.emoji) };

	let changes = 0;
	try {
		changes = (await insertCategory(db, member.party_id, award, member.id, Date.now()).run()).meta.changes;
	} catch (error) {
		if (isUniqueViolation(error)) throw apiError(409, duplicateTitle);
		throw error;
	}
	if (changes === 0) {
		// Nothing written: explain which condition failed.
		if ((await loadPhase(db, member.party_id)) !== "setup") throw apiError(409, setupOnly);
		const clash = await db.prepare("SELECT 1 FROM award_categories WHERE party_id = ? AND lower(title) = lower(?)").bind(member.party_id, award.title).first();
		throw apiError(409, clash ? duplicateTitle : `You can have up to ${MAX_AWARD_CATEGORIES} awards.`);
	}
	return respondWithState(c, member.party_id, 201);
});

awardRoutes.patch("/categories/:categoryId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const categoryId = requireCategoryId(c);
	const body = await readJsonObject(c, { maxBytes: 4096 });
	rejectUnknownKeys(body, ["title", "description", "emoji"]);
	if (body.title === undefined && body.description === undefined && body.emoji === undefined) throw apiError(400, "Nothing to update.");
	const category = await requireCategory(db, party.id, categoryId);
	await requireCategoryEditor(c, party, category);

	const title = body.title !== undefined ? parseTitle(body.title) : category.title;
	const description = body.description !== undefined ? parseDescription(body.description) : category.description;
	const emoji = body.emoji !== undefined ? parseEmoji(body.emoji) : category.emoji;
	let changes = 0;
	try {
		changes = (await db.prepare(`UPDATE award_categories SET title = ?, description = ?, emoji = ?
			WHERE id = ? AND party_id = ? AND ${inPhase("setup")}`)
			.bind(title, description, emoji, category.id, party.id, party.id).run()).meta.changes;
	} catch (error) {
		if (isUniqueViolation(error)) throw apiError(409, duplicateTitle);
		throw error;
	}
	if (changes === 0) throw apiError(409, setupOnly);
	return respondWithState(c, party.id);
});

awardRoutes.delete("/categories/:categoryId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const category = await requireCategory(db, party.id, requireCategoryId(c));
	await requireCategoryEditor(c, party, category);
	const { meta } = await db.prepare(`DELETE FROM award_categories WHERE id = ? AND party_id = ? AND ${inPhase("setup")}`)
		.bind(category.id, party.id, party.id).run();
	if (meta.changes === 0) throw apiError(409, setupOnly);
	return respondWithState(c, party.id);
});

awardRoutes.post("/starter-pack", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const organiser = await getMember(c, party.id);
	const now = Date.now();
	// One conditional insert per starter award, applied in order in one transaction: each skips itself
	// when the title exists, the cap is reached or the phase is no longer setup.
	let added = 0;
	try {
		const results = await db.batch(STARTER_AWARDS.map((award, index) => insertCategory(db, party.id, award, organiser?.id ?? null, now + index)));
		added = results.reduce((total, result) => total + result.meta.changes, 0);
	} catch (error) {
		if (isUniqueViolation(error)) throw apiError(409, "The awards changed meanwhile. Please try again.");
		throw error;
	}
	if (added === 0) {
		if ((await loadPhase(db, party.id)) !== "setup") throw apiError(409, setupOnly);
		const count = await db.prepare("SELECT COUNT(*) AS n FROM award_categories WHERE party_id = ?").bind(party.id).first<number>("n");
		throw apiError(409, (count ?? 0) >= MAX_AWARD_CATEGORIES ? `You already have ${MAX_AWARD_CATEGORIES} awards.` : "Every starter award is already on the list.");
	}
	return respondWithState(c, party.id, 201);
});

awardRoutes.put("/order", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const body = await readJsonObject(c, { maxBytes: 4096 });
	rejectUnknownKeys(body, ["categoryIds"]);
	const raw = body.categoryIds;
	if (!Array.isArray(raw) || raw.length > MAX_AWARD_CATEGORIES || !raw.every(isValidUuid)) {
		throw apiError(400, "Send every award id once, in the new order.");
	}
	const ids = raw.map((id) => id.toLowerCase());
	if (new Set(ids).size !== ids.length) throw apiError(400, "Send every award id once, in the new order.");
	const { results } = await db.prepare("SELECT id FROM award_categories WHERE party_id = ?").bind(party.id).all<{ id: string }>();
	const current = new Set(results.map((row) => row.id));
	if (current.size !== ids.length || !ids.every((id) => current.has(id))) {
		throw apiError(409, "The awards have changed. Refresh and try again.");
	}
	if (ids.length > 0) {
		await db.batch(ids.map((id, position) => db.prepare("UPDATE award_categories SET position = ? WHERE id = ? AND party_id = ?")
			.bind(position, id, party.id)));
	}
	return respondWithState(c, party.id);
});

awardRoutes.put("/phase", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["phase"]);
	if (!isAwardsPhase(body.phase)) throw apiError(400, "Phase must be setup, voting or revealed.");
	const target = body.phase;
	const current = await loadPhase(db, party.id);
	if (target === current) return respondWithState(c, party.id);
	if (current === "revealed") throw apiError(409, "The winners have been revealed, so the awards are final.");
	if (current === "setup" && target === "revealed") throw apiError(409, "Open the voting before revealing the winners.");

	const now = Date.now();
	const ensureRow = db.prepare("INSERT OR IGNORE INTO awards_state (party_id, phase, updated_at) VALUES (?, 'setup', ?)").bind(party.id, now);
	let changes: number;
	if (target === "voting") {
		const results = await db.batch([
			ensureRow,
			db.prepare(`UPDATE awards_state SET phase = 'voting', updated_at = ? WHERE party_id = ? AND phase = 'setup'
				AND EXISTS (SELECT 1 FROM award_categories WHERE party_id = ?)`).bind(now, party.id, party.id),
		]);
		changes = results[1].meta.changes;
		if (changes === 0) {
			const count = await db.prepare("SELECT COUNT(*) AS n FROM award_categories WHERE party_id = ?").bind(party.id).first<number>("n");
			if (!count) throw apiError(409, "Add at least one award before opening the voting.");
		}
	} else if (target === "setup") {
		// Back to setup clears every vote: awards may be renamed or replaced, so old votes would mislead.
		const results = await db.batch([
			db.prepare("UPDATE awards_state SET phase = 'setup', updated_at = ? WHERE party_id = ? AND phase = 'voting'").bind(now, party.id),
			db.prepare(`DELETE FROM award_votes WHERE category_id IN (SELECT id FROM award_categories WHERE party_id = ?)
				AND ${inPhase("setup")}`).bind(party.id, party.id),
		]);
		changes = results[0].meta.changes;
	} else {
		// Close voting first (no vote can be written after this), then freeze the results.
		changes = (await db.prepare("UPDATE awards_state SET phase = 'revealed', updated_at = ? WHERE party_id = ? AND phase = 'voting'")
			.bind(now, party.id).run()).meta.changes;
		if (changes > 0) {
			const { results } = await db.prepare("SELECT id FROM award_categories WHERE party_id = ?").bind(party.id).all<{ id: string }>();
			await freezeResults(db, party.id, results.map((row) => row.id));
		}
	}
	if (changes === 0) throw apiError(409, "The awards changed meanwhile. Refresh and try again.");
	return respondWithState(c, party.id);
});

awardRoutes.put("/categories/:categoryId/vote", async (c) => {
	const db = requireDb(c);
	const member = await requireMember(c, partyIdOf(c));
	const categoryId = requireCategoryId(c);
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["nomineeId"]);
	if (!isValidUuid(body.nomineeId)) throw apiError(400, "Choose who to vote for.");
	const nomineeId = body.nomineeId.toLowerCase();
	if (nomineeId === member.id) throw apiError(400, "Nice try! You can’t vote for yourself.");
	const category = await requireCategory(db, member.party_id, categoryId);

	const now = Date.now();
	// Written only while voting is open and the nominee belongs to this party (checked in the same statement).
	const { meta } = await db.prepare(`INSERT INTO award_votes (category_id, voter_member_id, nominee_member_id, created_at, updated_at)
		SELECT ?, ?, ?, ?, ?
		WHERE EXISTS (SELECT 1 FROM party_members WHERE id = ? AND party_id = ?) AND ${inPhase("voting")}
		ON CONFLICT (category_id, voter_member_id) DO UPDATE SET nominee_member_id = excluded.nominee_member_id, updated_at = excluded.updated_at`)
		.bind(category.id, member.id, nomineeId, now, now, nomineeId, member.party_id, member.party_id).run();
	if (meta.changes === 0) {
		if ((await loadPhase(db, member.party_id)) !== "voting") throw apiError(409, votingClosed);
		throw apiError(404, "That person is not part of this party.");
	}
	return respondWithState(c, member.party_id);
});

awardRoutes.delete("/categories/:categoryId/vote", async (c) => {
	const db = requireDb(c);
	const member = await requireMember(c, partyIdOf(c));
	const category = await requireCategory(db, member.party_id, requireCategoryId(c));
	const { meta } = await db.prepare(`DELETE FROM award_votes WHERE category_id = ? AND voter_member_id = ? AND ${inPhase("voting")}`)
		.bind(category.id, member.id, member.party_id).run();
	if (meta.changes === 0 && (await loadPhase(db, member.party_id)) !== "voting") throw apiError(409, votingClosed);
	return respondWithState(c, member.party_id);
});
