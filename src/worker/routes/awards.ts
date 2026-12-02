/**
 * Office awards. Mounted at /api/parties/:partyId/awards.
 *
 *   GET    /                               state for the caller (member): phase, categories, my votes
 *   POST   /categories                     add a category (member, setup phase)
 *   PATCH  /categories/:categoryId         edit (organiser or the person who added it, setup phase)
 *   DELETE /categories/:categoryId         remove (organiser or the person who added it, setup phase)
 *   POST   /starter-pack                   add the starter categories that are missing (organiser, setup)
 *   PUT    /order                          reorder categories for the reveal (organiser)
 *   PUT    /phase                          move between setup / voting / revealed (organiser)
 *   PUT    /categories/:categoryId/vote    cast or change my vote (member, voting phase)
 *   DELETE /categories/:categoryId/vote    withdraw my vote (member, voting phase)
 *
 * Votes are secret. Responses only ever include the caller's own vote and the number of voters per
 * category; once revealed, each category's winners (joint winners on a tie) with their vote counts.
 * Every mutation responds with the full state, `{ awards }`, exactly like GET.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getMember, isAdmin, requireAdmin, requireMember, requireParty } from "../lib/party-auth.ts";
import { MAX_PARTY_MEMBERS, type PartyMemberRow, type PartyRow } from "../lib/parties.ts";
import { isValidUuid, optionalText, requiredText } from "../lib/validation.ts";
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
	result: { winners: AwardWinnerDto[]; totalVotes: number } | null;
}

export interface AwardsStateDto {
	phase: AwardsPhase;
	maxCategories: number;
	categories: AwardCategoryDto[];
}

const partyIdOf = (c: AwardsContext): string => c.req.param("partyId") ?? "";

async function loadPhase(db: D1Database, partyId: string): Promise<AwardsPhase> {
	const phase = await db.prepare("SELECT phase FROM awards_state WHERE party_id = ?").bind(partyId).first<string>("phase");
	return isAwardsPhase(phase) ? phase : "setup";
}

async function loadState(db: D1Database, partyId: string, memberId: string | null): Promise<AwardsStateDto> {
	const [phase, categories, counts, mine] = await Promise.all([
		loadPhase(db, partyId),
		db.prepare(`SELECT id, party_id, title, description, emoji, position, created_by_member_id, created_at
			FROM award_categories WHERE party_id = ? ORDER BY position ASC, created_at ASC, id ASC LIMIT ?`)
			.bind(partyId, MAX_AWARD_CATEGORIES).all<CategoryRow>(),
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

	let results: Map<string, AwardCategoryDto["result"]> | undefined;
	if (phase === "revealed") {
		const [votes, members] = await Promise.all([
			db.prepare(`SELECT v.category_id AS categoryId, v.nominee_member_id AS nomineeId FROM award_votes v
				JOIN award_categories c ON c.id = v.category_id WHERE c.party_id = ?`)
				.bind(partyId).all<{ categoryId: string; nomineeId: string }>(),
			db.prepare("SELECT id, name FROM party_members WHERE party_id = ? ORDER BY created_at ASC, id ASC LIMIT ?")
				.bind(partyId, MAX_PARTY_MEMBERS).all<Pick<PartyMemberRow, "id" | "name">>(),
		]);
		const names = new Map(members.results.map((member) => [member.id, member.name]));
		const tallies = tallyAwards(categories.results.map((row) => row.id), votes.results, members.results.map((member) => member.id));
		results = new Map([...tallies].map(([categoryId, tally]) => [categoryId, {
			totalVotes: tally.totalVotes,
			winners: tally.winners.map((winner) => ({ memberId: winner.nomineeId, name: names.get(winner.nomineeId) ?? "", votes: winner.votes })),
		}]));
	}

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

function requirePhase(phase: AwardsPhase, expected: AwardsPhase, message: string): void {
	if (phase !== expected) throw apiError(409, message);
}

const setupOnly = "Categories can only be changed while the awards are being set up.";

function parseEmoji(value: unknown): string {
	if (value === undefined || value === null || value === "") return DEFAULT_AWARD_EMOJI;
	if (!isValidAwardEmoji(value)) throw apiError(400, "Choose a single emoji for the award.");
	return value;
}

const parseTitle = (value: unknown) => requiredText(value, "Award title", { max: AWARD_TITLE_MAX });
const parseDescription = (value: unknown) => optionalText(value, "Description", { max: AWARD_DESCRIPTION_MAX });

async function assertUniqueTitle(db: D1Database, partyId: string, title: string, exceptId?: string): Promise<void> {
	const clash = await db.prepare("SELECT id FROM award_categories WHERE party_id = ? AND lower(title) = lower(?) AND id <> ?")
		.bind(partyId, title, exceptId ?? "").first();
	if (clash) throw apiError(409, "There is already an award with that title.");
}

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
	const title = parseTitle(body.title);
	const description = parseDescription(body.description);
	const emoji = parseEmoji(body.emoji);
	requirePhase(await loadPhase(db, member.party_id), "setup", setupOnly);
	await assertUniqueTitle(db, member.party_id, title);

	// Insert at the end, respecting the per-party cap, in one statement.
	const inserted = await db.prepare(`
		INSERT INTO award_categories (id, party_id, title, description, emoji, position, created_by_member_id, created_at)
		SELECT ?, ?, ?, ?, ?, COALESCE((SELECT MAX(position) + 1 FROM award_categories WHERE party_id = ?), 0), ?, ?
		WHERE (SELECT COUNT(*) FROM award_categories WHERE party_id = ?) < ?
		RETURNING id
	`).bind(crypto.randomUUID(), member.party_id, title, description, emoji, member.party_id, member.id, Date.now(),
		member.party_id, MAX_AWARD_CATEGORIES).first();
	if (!inserted) throw apiError(409, `You can have up to ${MAX_AWARD_CATEGORIES} awards.`);
	return respondWithState(c, member.party_id, 201);
});

awardRoutes.patch("/categories/:categoryId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const categoryId = requireCategoryId(c);
	const body = await readJsonObject(c, { maxBytes: 4096 });
	rejectUnknownKeys(body, ["title", "description", "emoji"]);
	const category = await requireCategory(db, party.id, categoryId);
	await requireCategoryEditor(c, party, category);
	requirePhase(await loadPhase(db, party.id), "setup", setupOnly);

	const title = body.title !== undefined ? parseTitle(body.title) : category.title;
	const description = body.description !== undefined ? parseDescription(body.description) : category.description;
	const emoji = body.emoji !== undefined ? parseEmoji(body.emoji) : category.emoji;
	if (body.title === undefined && body.description === undefined && body.emoji === undefined) throw apiError(400, "Nothing to update.");
	if (title.toLowerCase() !== category.title.toLowerCase()) await assertUniqueTitle(db, party.id, title, category.id);

	await db.prepare("UPDATE award_categories SET title = ?, description = ?, emoji = ? WHERE id = ? AND party_id = ?")
		.bind(title, description, emoji, category.id, party.id).run();
	return respondWithState(c, party.id);
});

awardRoutes.delete("/categories/:categoryId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, partyIdOf(c));
	const category = await requireCategory(db, party.id, requireCategoryId(c));
	await requireCategoryEditor(c, party, category);
	requirePhase(await loadPhase(db, party.id), "setup", setupOnly);
	await db.prepare("DELETE FROM award_categories WHERE id = ? AND party_id = ?").bind(category.id, party.id).run();
	return respondWithState(c, party.id);
});

awardRoutes.post("/starter-pack", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdOf(c));
	requirePhase(await loadPhase(db, party.id), "setup", setupOnly);
	const { results } = await db.prepare("SELECT title, position FROM award_categories WHERE party_id = ?")
		.bind(party.id).all<Pick<CategoryRow, "title" | "position">>();
	const existing = new Set(results.map((row) => row.title.toLowerCase()));
	const room = MAX_AWARD_CATEGORIES - results.length;
	const toAdd = STARTER_AWARDS.filter((award) => !existing.has(award.title.toLowerCase())).slice(0, Math.max(0, room));
	if (toAdd.length === 0) {
		throw apiError(409, room <= 0 ? `You already have ${MAX_AWARD_CATEGORIES} awards.` : "Every starter award is already on the list.");
	}
	const organiser = await getMember(c, party.id);
	const start = results.reduce((max, row) => Math.max(max, row.position + 1), 0);
	const now = Date.now();
	await db.batch(toAdd.map((award, index) => db.prepare(`
		INSERT INTO award_categories (id, party_id, title, description, emoji, position, created_by_member_id, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`).bind(crypto.randomUUID(), party.id, award.title, award.description, award.emoji, start + index, organiser?.id ?? null, now + index)));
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
	const phase = body.phase;
	if (phase !== "setup") {
		const count = await db.prepare("SELECT COUNT(*) AS n FROM award_categories WHERE party_id = ?").bind(party.id).first<number>("n");
		if (!count) throw apiError(409, "Add at least one award before opening the voting.");
	}
	await db.prepare(`INSERT INTO awards_state (party_id, phase, updated_at) VALUES (?, ?, ?)
		ON CONFLICT (party_id) DO UPDATE SET phase = excluded.phase, updated_at = excluded.updated_at`)
		.bind(party.id, phase, Date.now()).run();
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
	const category = await requireCategory(db, member.party_id, categoryId);
	requirePhase(await loadPhase(db, member.party_id), "voting", "Voting is not open right now.");
	if (nomineeId === member.id) throw apiError(400, "Nice try! You can’t vote for yourself.");
	const nominee = await db.prepare("SELECT id FROM party_members WHERE id = ? AND party_id = ?").bind(nomineeId, member.party_id).first();
	if (!nominee) throw apiError(404, "That person is not part of this party.");

	const now = Date.now();
	await db.prepare(`INSERT INTO award_votes (category_id, voter_member_id, nominee_member_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT (category_id, voter_member_id) DO UPDATE SET nominee_member_id = excluded.nominee_member_id, updated_at = excluded.updated_at`)
		.bind(category.id, member.id, nomineeId, now, now).run();
	return respondWithState(c, member.party_id);
});

awardRoutes.delete("/categories/:categoryId/vote", async (c) => {
	const db = requireDb(c);
	const member = await requireMember(c, partyIdOf(c));
	const category = await requireCategory(db, member.party_id, requireCategoryId(c));
	requirePhase(await loadPhase(db, member.party_id), "voting", "Voting is not open right now.");
	await db.prepare("DELETE FROM award_votes WHERE category_id = ? AND voter_member_id = ?").bind(category.id, member.id).run();
	return respondWithState(c, member.party_id);
});
