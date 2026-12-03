/**
 * Date poll (Doodle-style availability). Mounted at /api/parties/:partyId/dates.
 *
 *   GET    /                    poll view: options + tallies + ranking, every member's answers, who's pending
 *   PUT    /answers             member: { answers: { [optionId]: "yes" | "maybe" | "no" | null } } (null clears)
 *   POST   /options             organiser: { date | dates[], startTime?, label? } (duplicates are skipped)
 *   DELETE /options/:optionId   organiser
 *   PATCH  /                    organiser: { status?: "open" | "closed", deadline?: epochMs | null }
 *   POST   /lock                organiser: { optionId } → closes the poll and sets the party date/time
 *
 * Every write returns the fresh poll view (same shape as GET). Readers are members or the organiser.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getMember, isAdmin, requireAdmin, requireMember, requireParty } from "../lib/party-auth.ts";
import { onAppSql } from "../lib/members.ts";
import type { PartyMemberRow, PartyRow } from "../lib/parties.ts";
import { isValidIsoDate, isValidTime, isValidUuid, optionalText } from "../lib/validation.ts";
import {
	buildDatePollView, isDateAnswer, MAX_DATE_OPTION_LABEL, MAX_DATE_OPTIONS,
	type DateAnswer, type DatePollMemberAnswers, type DatePollState, type DatePollView,
} from "../../shared/date-poll.ts";

export const dateRoutes = new Hono<AppEnv>();

/** Deadlines may be set up to a year ahead. */
const MAX_DEADLINE_AHEAD_MS = 366 * 86_400_000;

interface DateOptionRow {
	id: string;
	date: string;
	start_time: string | null;
	label: string | null;
}

interface DatePollRow {
	status: "open" | "closed";
	deadline: number | null;
	chosen_option_id: string | null;
}

interface ResponseRow {
	option_id: string;
	member_id: string;
	answer: DateAnswer;
}

function partyIdParam(c: Context<AppEnv>): string {
	return c.req.param("partyId") ?? "";
}

async function loadPollState(db: D1Database, partyId: string): Promise<DatePollState> {
	const row = await db.prepare("SELECT status, deadline, chosen_option_id FROM date_polls WHERE party_id = ?")
		.bind(partyId).first<DatePollRow>();
	return { status: row?.status ?? "open", deadline: row?.deadline ?? null, chosenOptionId: row?.chosen_option_id ?? null };
}

async function loadView(db: D1Database, partyId: string, myMemberId: string | null): Promise<DatePollView> {
	const [pollResult, optionsResult, membersResult, responsesResult] = await db.batch([
		db.prepare("SELECT status, deadline, chosen_option_id FROM date_polls WHERE party_id = ?").bind(partyId),
		// Both are capped on insert (MAX_DATE_OPTIONS here, MAX_PARTY_MEMBERS on join), so no LIMIT that could hide rows.
		db.prepare("SELECT id, date, start_time, label FROM date_options WHERE party_id = ? ORDER BY date, start_time").bind(partyId),
		db.prepare(`SELECT id, name, ${onAppSql()} AS on_app FROM party_members WHERE party_id = ? ORDER BY created_at ASC, rowid ASC`).bind(partyId),
		db.prepare(`SELECT r.option_id, r.member_id, r.answer FROM date_responses r
			JOIN date_options o ON o.id = r.option_id WHERE o.party_id = ?`).bind(partyId),
	]);
	const pollRow = (pollResult.results as DatePollRow[])[0];
	const members = new Map<string, DatePollMemberAnswers>(
		(membersResult.results as (Pick<PartyMemberRow, "id" | "name"> & { on_app: number })[])
			.map((row) => [row.id, { id: row.id, name: row.name, answers: {}, onApp: Boolean(row.on_app) }]),
	);
	for (const response of responsesResult.results as ResponseRow[]) {
		const member = members.get(response.member_id);
		if (member) member.answers[response.option_id] = response.answer;
	}
	return buildDatePollView({
		poll: { status: pollRow?.status ?? "open", deadline: pollRow?.deadline ?? null, chosenOptionId: pollRow?.chosen_option_id ?? null },
		options: (optionsResult.results as DateOptionRow[]).map((row) => ({ id: row.id, date: row.date, startTime: row.start_time, label: row.label })),
		members: [...members.values()],
		myMemberId,
		now: Date.now(),
	});
}

/** Responds with the fresh poll view for the caller. */
async function respondWithView(c: Context<AppEnv>, party: Pick<PartyRow, "id">, status: 200 | 201 = 200): Promise<Response> {
	const member = await getMember(c, party.id);
	const view = await loadView(requireDb(c), party.id, member?.id ?? null);
	noStore(c);
	return c.json(view, status);
}

/** Creates the poll state row with defaults if it does not exist yet (never touches an existing row). */
function ensurePollRow(db: D1Database, partyId: string): D1PreparedStatement {
	return db.prepare(`INSERT INTO date_polls (party_id, status, deadline, chosen_option_id, updated_at)
		VALUES (?, 'open', NULL, NULL, ?) ON CONFLICT (party_id) DO NOTHING`).bind(partyId, Date.now());
}

/** True for SQLite/D1 foreign key violations (e.g. a date option deleted while answers were being saved). */
function isForeignKeyError(error: unknown): boolean {
	return error instanceof Error && /FOREIGN KEY/i.test(error.message);
}

function requireOpen(state: DatePollState): void {
	if (state.status === "closed") throw apiError(409, "The date poll is closed. Reopen it to make changes.");
}

dateRoutes.get("/", async (c) => {
	const partyId = partyIdParam(c);
	const member = await getMember(c, partyId);
	if (!member) {
		const party = await requireParty(c, partyId);
		if (!(await isAdmin(c, party))) throw apiError(403, "Join this party first.");
	}
	return respondWithView(c, { id: partyId });
});

dateRoutes.put("/answers", async (c) => {
	const db = requireDb(c);
	const member = await requireMember(c, partyIdParam(c));
	const body = await readJsonObject(c, { invalidMessage: "Your answers must be sent as JSON." });
	rejectUnknownKeys(body, ["answers"]);
	const answers = body.answers;
	if (answers === null || typeof answers !== "object" || Array.isArray(answers)) {
		throw apiError(400, "Answers must be an object of date option ids to yes, maybe or no.");
	}
	const entries = Object.entries(answers);
	if (entries.length === 0) throw apiError(400, "Send at least one answer.");
	if (entries.length > MAX_DATE_OPTIONS) throw apiError(400, `Send at most ${MAX_DATE_OPTIONS} answers.`);
	for (const [optionId, answer] of entries) {
		if (!isValidUuid(optionId)) throw apiError(400, "A date option id is invalid.");
		if (answer !== null && !isDateAnswer(answer)) throw apiError(400, "Each answer must be yes, maybe, no or null.");
	}

	const state = await loadPollState(db, member.party_id);
	requireOpen(state);
	if (state.deadline !== null && Date.now() > state.deadline) throw apiError(409, "The deadline for this poll has passed.");

	const { results: known } = await db.prepare("SELECT id FROM date_options WHERE party_id = ?")
		.bind(member.party_id).all<{ id: string }>();
	const knownIds = new Set(known.map((row) => row.id));
	if (entries.some(([optionId]) => !knownIds.has(optionId))) {
		throw apiError(404, "One of those dates is no longer in the poll. Refresh and try again.");
	}

	const now = Date.now();
	try {
		await db.batch(entries.map(([optionId, answer]) => answer === null
			? db.prepare("DELETE FROM date_responses WHERE option_id = ? AND member_id = ?").bind(optionId, member.id)
			: db.prepare(`INSERT INTO date_responses (option_id, member_id, answer, updated_at) VALUES (?, ?, ?, ?)
				ON CONFLICT (option_id, member_id) DO UPDATE SET answer = excluded.answer, updated_at = excluded.updated_at`)
				.bind(optionId, member.id, answer as DateAnswer, now)));
	} catch (error) {
		// An option (or this membership) was deleted between the check above and the write.
		if (isForeignKeyError(error)) throw apiError(404, "One of those dates is no longer in the poll. Refresh and try again.");
		throw error;
	}
	return respondWithView(c, { id: member.party_id });
});

dateRoutes.post("/options", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdParam(c));
	const body = await readJsonObject(c, { invalidMessage: "Dates must be sent as JSON." });
	rejectUnknownKeys(body, ["date", "dates", "startTime", "label"]);

	if ((body.date === undefined) === (body.dates === undefined)) throw apiError(400, "Send either a date or a list of dates.");
	let dates: unknown[];
	if (body.dates !== undefined) {
		if (!Array.isArray(body.dates) || body.dates.length === 0) throw apiError(400, "Dates must be a non-empty list.");
		if (body.dates.length > MAX_DATE_OPTIONS) throw apiError(400, `Add at most ${MAX_DATE_OPTIONS} dates at once.`);
		dates = body.dates;
	} else {
		dates = [body.date];
	}
	if (!dates.every(isValidIsoDate)) throw apiError(400, "Choose valid dates (YYYY-MM-DD).");
	const startTime = body.startTime === undefined || body.startTime === null || body.startTime === "" ? null : body.startTime;
	if (startTime !== null && !isValidTime(startTime)) throw apiError(400, "Choose a valid start time (HH:MM, 24-hour).");
	const label = optionalText(body.label, "Label", { max: MAX_DATE_OPTION_LABEL });

	const state = await loadPollState(db, party.id);
	requireOpen(state);

	const { results: existing } = await db.prepare("SELECT date, start_time FROM date_options WHERE party_id = ?")
		.bind(party.id).all<Pick<DateOptionRow, "date" | "start_time">>();
	const taken = new Set(existing.map((row) => `${row.date} ${row.start_time ?? ""}`));
	const fresh = [...new Set(dates as string[])].filter((date) => !taken.has(`${date} ${startTime ?? ""}`));
	if (fresh.length === 0) throw apiError(409, dates.length === 1 ? "That date is already in the poll." : "Those dates are already in the poll.");
	if (existing.length + fresh.length > MAX_DATE_OPTIONS) {
		const room = Math.max(0, MAX_DATE_OPTIONS - existing.length);
		throw apiError(409, room === 0
			? `The poll already has the maximum of ${MAX_DATE_OPTIONS} dates.`
			: `The poll can hold ${MAX_DATE_OPTIONS} dates; there is room for ${room} more.`);
	}

	// One statement, all or nothing: the cap is re-checked in SQL so concurrent adds can never exceed it.
	// (SQLite materialises the SELECT before inserting because it reads the target table.)
	const rows = JSON.stringify(fresh.map((date) => [crypto.randomUUID(), date]));
	const inserted = await db.prepare(`INSERT INTO date_options (id, party_id, date, start_time, label, created_at)
		SELECT json_extract(value, '$[0]'), ?, json_extract(value, '$[1]'), ?, ?, ?
		FROM json_each(?)
		WHERE (SELECT COUNT(*) FROM date_options WHERE party_id = ?) + json_array_length(?) <= ?
		ON CONFLICT DO NOTHING`)
		.bind(party.id, startTime, label, Date.now(), rows, party.id, rows, MAX_DATE_OPTIONS).run();
	if (!inserted.meta.changes) throw apiError(409, "The poll changed while you were adding dates. Refresh and try again.");
	return respondWithView(c, party, 201);
});

dateRoutes.delete("/options/:optionId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdParam(c));
	const optionId = c.req.param("optionId");
	if (!isValidUuid(optionId)) throw apiError(400, "The date option id is invalid.");
	const state = await loadPollState(db, party.id);
	if (state.chosenOptionId === optionId) throw apiError(409, "That date is locked in. Reopen the poll before removing it.");
	const result = await db.prepare("DELETE FROM date_options WHERE id = ? AND party_id = ?").bind(optionId, party.id).run();
	if (!result.meta.changes) throw apiError(404, "That date is not in this poll.");
	return respondWithView(c, party);
});

dateRoutes.patch("/", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdParam(c));
	const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Poll settings must be sent as JSON." });
	rejectUnknownKeys(body, ["status", "deadline"]);
	if (body.status === undefined && body.deadline === undefined) throw apiError(400, "Nothing to update.");

	const now = Date.now();
	// Only the columns this request changes are written, so concurrent organiser actions don't clobber each other.
	const assignments: string[] = [];
	const values: (string | number | null)[] = [];
	if (body.status !== undefined) {
		if (body.status !== "open" && body.status !== "closed") throw apiError(400, "Status must be open or closed.");
		assignments.push("status = ?");
		values.push(body.status);
		if (body.status === "open") {
			// Reopening releases the locked-in choice (the party's date stays until a new lock-in)…
			assignments.push("chosen_option_id = NULL");
			// …and drops a deadline that has already passed, or the reopened poll would still refuse answers.
			if (body.deadline === undefined) {
				assignments.push("deadline = CASE WHEN deadline IS NOT NULL AND deadline <= ? THEN NULL ELSE deadline END");
				values.push(now);
			}
		}
	}
	if (body.deadline !== undefined) {
		if (body.deadline !== null) {
			if (typeof body.deadline !== "number" || !Number.isSafeInteger(body.deadline)) {
				throw apiError(400, "The deadline must be a time in milliseconds.");
			}
			if (body.deadline <= now) throw apiError(400, "Choose a deadline in the future.");
			if (body.deadline > now + MAX_DEADLINE_AHEAD_MS) throw apiError(400, "Choose a deadline within the next year.");
		}
		assignments.push("deadline = ?");
		values.push(body.deadline);
	}
	await db.batch([
		ensurePollRow(db, party.id),
		// Column names are fixed strings above, never taken from the request.
		db.prepare(`UPDATE date_polls SET ${assignments.join(", ")}, updated_at = ? WHERE party_id = ?`).bind(...values, now, party.id),
	]);
	return respondWithView(c, party);
});

dateRoutes.post("/lock", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, partyIdParam(c));
	const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Choose a date to lock in." });
	rejectUnknownKeys(body, ["optionId"]);
	if (!isValidUuid(body.optionId)) throw apiError(400, "Choose a date to lock in.");
	const option = await db.prepare("SELECT id, date, start_time, label FROM date_options WHERE id = ? AND party_id = ?")
		.bind(body.optionId, party.id).first<DateOptionRow>();
	if (!option) throw apiError(404, "That date is not in this poll.");

	const now = Date.now();
	try {
		await db.batch([
			ensurePollRow(db, party.id),
			db.prepare("UPDATE date_polls SET status = 'closed', chosen_option_id = ?, updated_at = ? WHERE party_id = ?")
				.bind(option.id, now, party.id),
			// Keep the party's existing start time when the option has none.
			db.prepare("UPDATE parties SET event_date = ?, start_time = coalesce(?, start_time), updated_at = ? WHERE id = ?")
				.bind(option.date, option.start_time, now, party.id),
		]);
	} catch (error) {
		if (isForeignKeyError(error)) throw apiError(404, "That date was just removed from the poll.");
		throw error;
	}
	return respondWithView(c, party);
});
