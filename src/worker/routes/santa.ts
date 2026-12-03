/**
 * Secret Santa. Mounted at /api/parties/:partyId/santa.
 *
 *   GET    /                               state for the caller (members, or the organiser)
 *   PUT    /settings                       organiser: spend limit, exchange date, notes (partial)
 *   POST   /participants                   join (self), or organiser adds { memberId }
 *   DELETE /participants/:memberId         leave (self) or organiser removes
 *   PUT    /wishlist                       participant edits their own wishlist (allowed after the draw)
 *   POST   /exclusions                     organiser: { memberA, memberB } must not be paired
 *   DELETE /exclusions/:memberA/:memberB   organiser
 *   POST   /draw                           organiser: draw names (locks joining/leaving/exclusions)
 *   POST   /reset                          organiser: delete the draw and reopen
 *   POST   /reveal                         participant: deliberately unwrap their own match
 *
 * PRIVACY: the full assignment list is never returned to anyone, organiser included. A member only
 * receives their own receiver (after POST /reveal); the organiser only sees who has opened theirs.
 * Exclusions are public to the party and can't squeeze anyone below SANTA_MIN_PARTNERS options, the
 * draw count is public (no silent redraw-shopping), and members in a draw can't be deleted (FK NO
 * ACTION) because a vanished row would reveal who their Santa was.
 * Every mutation responds with `{ state }`, the same shape as GET, computed for the caller.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getMember, isAdmin, requireAdmin, requireParty } from "../lib/party-auth.ts";
import { hasDeviceSql, isOnApp, onAppSql } from "../lib/members.ts";
import type { PartyMemberRow, PartyRow } from "../lib/parties.ts";
import { isValidIsoDate, isValidUuid, optionalText } from "../lib/validation.ts";
import {
	SANTA_MAX_EXCLUSIONS, SANTA_MAX_SPEND_LIMIT_PENCE, SANTA_MIN_PARTNERS, SANTA_NOTES_MAX, SANTA_WISHLIST_MAX,
	cryptoRandom, drawSecretSanta, exclusionKey, listNames, underConstrainedParticipants, validateAssignments,
	type SantaMatchDto, type SantaStateDto, type SantaStatus,
} from "../../shared/secret-santa.ts";

export const santaRoutes = new Hono<AppEnv>();

interface SettingsRow {
	spend_limit_pence: number | null;
	exchange_date: string | null;
	notes: string | null;
	status: SantaStatus;
	drawn_at: number | null;
	draw_count: number;
	last_drawn_at: number | null;
}

interface ParticipantRow {
	member_id: string;
	name: string;
	wishlist: string | null;
	joined_at: number;
	/** From this participant's OWN assignment row (as giver) only, so it reveals nothing about pairs. */
	has_assignment: number;
	revealed_at: number | null;
}

interface Viewer {
	party: PartyRow;
	member: PartyMemberRow | undefined;
	admin: boolean;
}

const defaultSettings: SettingsRow = {
	spend_limit_pence: null, exchange_date: null, notes: null, status: "open", drawn_at: null, draw_count: 0, last_drawn_at: null,
};

/** Members and the organiser may use Secret Santa; anyone else must join the party first. */
async function requireViewer(c: Context<AppEnv>): Promise<Viewer> {
	const party = await requireParty(c, c.req.param("partyId")!);
	const [member, admin] = await Promise.all([getMember(c, party.id), isAdmin(c, party)]);
	if (!member && !admin) throw apiError(403, "Join this party first.");
	return { party, member, admin };
}

function requireJoinedMember(viewer: Viewer): PartyMemberRow {
	if (!viewer.member) throw apiError(403, "Join this party first.");
	return viewer.member;
}

async function loadSettings(db: D1Database, partyId: string): Promise<SettingsRow> {
	const row = await db.prepare(
		"SELECT spend_limit_pence, exchange_date, notes, status, drawn_at, draw_count, last_drawn_at FROM santa_settings WHERE party_id = ?",
	).bind(partyId).first<SettingsRow>();
	return row ?? defaultSettings;
}

function assertOpen(settings: SettingsRow, message: string): void {
	if (settings.status === "drawn") throw apiError(409, message);
}

/** Reads an optional JSON object body: an empty body is treated as `{}`. */
async function readOptionalJson(c: Context<AppEnv>): Promise<Record<string, unknown>> {
	const raw = await c.req.text();
	if (!raw.trim()) return {};
	return readJsonObject(c, { maxBytes: 4096 });
}

function parseMemberId(value: unknown, label = "The member id"): string {
	if (!isValidUuid(value)) throw apiError(400, `${label} is invalid.`);
	return value.toLowerCase();
}

async function loadPartyMember(db: D1Database, partyId: string, memberId: string): Promise<PartyMemberRow & { has_device: number }> {
	// has_device: linked through member_devices (0012), so isOnApp() counts multi-device members.
	const member = await db.prepare(`SELECT m.id, m.party_id, m.browser_id, m.user_id, m.name, m.created_at, ${hasDeviceSql("m")} AS has_device
		FROM party_members m WHERE m.id = ? AND m.party_id = ?`)
		.bind(memberId, partyId).first<PartyMemberRow & { has_device: number }>();
	if (!member) throw apiError(404, "That person is not part of this party.");
	return member;
}

/** Builds the caller-specific state. Never includes anyone else's match. */
async function buildState(db: D1Database, viewer: Viewer): Promise<SantaStateDto> {
	const partyId = viewer.party.id;
	const [settings, participantResult, exclusionResult, coverage, offAppResult] = await Promise.all([
		loadSettings(db, partyId),
		db.prepare(`
			SELECT p.member_id, m.name, p.wishlist, p.joined_at,
				(a.giver_member_id IS NOT NULL) AS has_assignment, a.revealed_at
			FROM santa_participants p
			JOIN party_members m ON m.id = p.member_id AND m.party_id = p.party_id
			LEFT JOIN santa_assignments a ON a.party_id = p.party_id AND a.giver_member_id = p.member_id
			WHERE p.party_id = ?
			ORDER BY p.joined_at ASC, m.name ASC
		`).bind(partyId).all<ParticipantRow>(),
		db.prepare("SELECT member_a, member_b FROM santa_exclusions WHERE party_id = ? ORDER BY created_at ASC LIMIT ?")
			.bind(partyId, SANTA_MAX_EXCLUSIONS).all<{ member_a: string; member_b: string }>(),
		// Aggregate-only integrity check: does the draw still cover exactly the current participants?
		db.prepare(`
			SELECT COUNT(*) AS total,
				SUM(EXISTS (SELECT 1 FROM santa_participants g WHERE g.party_id = a.party_id AND g.member_id = a.giver_member_id)
					AND EXISTS (SELECT 1 FROM santa_participants r WHERE r.party_id = a.party_id AND r.member_id = a.receiver_member_id)) AS valid
			FROM santa_assignments a WHERE a.party_id = ?
		`).bind(partyId).first<{ total: number; valid: number | null }>(),
		// Capped by MAX_PARTY_MEMBERS on insert.
		db.prepare(`SELECT m.id FROM party_members m WHERE m.party_id = ? AND NOT ${onAppSql("m")} ORDER BY m.created_at ASC, m.rowid ASC`)
			.bind(partyId).all<{ id: string }>(),
	]);
	const participants = participantResult.results;
	const drawn = settings.status === "drawn";
	const mine = viewer.member ? participants.find((row) => row.member_id === viewer.member!.id) : undefined;
	const drawBroken = drawn && !(coverage && coverage.total === participants.length && (coverage.valid ?? 0) === participants.length);

	let myMatch: SantaMatchDto | null = null;
	if (drawn && mine) {
		const match = await db.prepare(`
			SELECT a.receiver_member_id, a.revealed_at, m.name, r.wishlist
			FROM santa_assignments a
			JOIN party_members m ON m.id = a.receiver_member_id AND m.party_id = a.party_id
			JOIN santa_participants r ON r.party_id = a.party_id AND r.member_id = a.receiver_member_id
			WHERE a.party_id = ? AND a.giver_member_id = ?
		`).bind(partyId, mine.member_id).first<{ receiver_member_id: string; revealed_at: number | null; name: string; wishlist: string | null }>();
		if (match) {
			myMatch = match.revealed_at === null
				? { revealed: false }
				: {
					revealed: true,
					receiverId: match.receiver_member_id,
					receiverName: match.name,
					receiverWishlist: match.wishlist,
					revealedAt: match.revealed_at,
				};
		}
	}

	return {
		settings: {
			spendLimitPence: settings.spend_limit_pence,
			exchangeDate: settings.exchange_date,
			notes: settings.notes,
			status: settings.status,
			drawnAt: settings.drawn_at,
			drawCount: settings.draw_count,
			lastDrawnAt: settings.last_drawn_at,
		},
		participants: participants.map((row) => ({
			memberId: row.member_id, name: row.name, hasWishlist: row.wishlist !== null, joinedAt: row.joined_at,
		})),
		me: { participating: Boolean(mine), wishlist: mine?.wishlist ?? null },
		myMatch,
		drawBroken,
		exclusions: exclusionResult.results.map((row) => ({ memberA: row.member_a, memberB: row.member_b })),
		progress: viewer.admin && drawn
			? {
				// Each person's status comes only from their own row; if the draw is broken, no names at all.
				revealedCount: participants.filter((row) => row.has_assignment && row.revealed_at !== null).length,
				total: participants.length,
				notRevealed: drawBroken
					? null
					: participants
						.filter((row) => row.revealed_at === null)
						.map((row) => ({ memberId: row.member_id, name: row.name })),
			}
			: null,
		offAppMemberIds: offAppResult.results.map((row) => row.id),
	};
}

async function respondWithState(c: Context<AppEnv>, viewer: Viewer, status: 200 | 201 = 200) {
	const state = await buildState(requireDb(c), viewer);
	noStore(c);
	return c.json({ state }, status);
}

santaRoutes.get("/", async (c) => {
	const viewer = await requireViewer(c);
	return respondWithState(c, viewer);
});

santaRoutes.put("/settings", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Secret Santa settings must be valid JSON." });
	rejectUnknownKeys(body, ["spendLimitPence", "exchangeDate", "notes"]);
	if (Object.keys(body).length === 0) throw apiError(400, "Nothing to update.");

	const merged = { ...(await loadSettings(db, party.id)) };
	if (body.spendLimitPence !== undefined) {
		const value = body.spendLimitPence;
		if (value !== null && (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > SANTA_MAX_SPEND_LIMIT_PENCE)) {
			throw apiError(400, "The spend limit must be a whole number of pence between 0 and 100,000 (£1,000).");
		}
		merged.spend_limit_pence = value;
	}
	if (body.exchangeDate !== undefined) {
		const value = body.exchangeDate;
		if (value !== null && value !== "" && !isValidIsoDate(value)) throw apiError(400, "Choose a valid exchange date (YYYY-MM-DD).");
		merged.exchange_date = value === "" ? null : value;
	}
	if (body.notes !== undefined) merged.notes = optionalText(body.notes, "Notes", { max: SANTA_NOTES_MAX, multiline: true });

	await db.prepare(`
		INSERT INTO santa_settings (party_id, spend_limit_pence, exchange_date, notes, status, drawn_at, updated_at)
		VALUES (?, ?, ?, ?, 'open', NULL, ?)
		ON CONFLICT (party_id) DO UPDATE SET spend_limit_pence = excluded.spend_limit_pence,
			exchange_date = excluded.exchange_date, notes = excluded.notes, updated_at = excluded.updated_at
	`).bind(party.id, merged.spend_limit_pence, merged.exchange_date, merged.notes, Date.now()).run();
	return respondWithState(c, { party, member: await getMember(c, party.id), admin: true });
});

santaRoutes.post("/participants", async (c) => {
	const db = requireDb(c);
	const viewer = await requireViewer(c);
	const body = await readOptionalJson(c);
	rejectUnknownKeys(body, ["memberId"]);
	const targetId = body.memberId === undefined ? requireJoinedMember(viewer).id : parseMemberId(body.memberId);
	if (targetId !== viewer.member?.id && !viewer.admin) throw apiError(403, "Only the organiser can add other people.");
	const target = await loadPartyMember(db, viewer.party.id, targetId);
	if (!isOnApp(target)) {
		throw apiError(409, `${target.name} hasn’t joined the party on their own device yet, so they couldn’t see their match.`);
	}

	const lockedMessage = "Names have already been drawn. The organiser needs to reset the draw before anyone else can join.";
	const inserted = await db.prepare(`
		INSERT INTO santa_participants (party_id, member_id, wishlist, joined_at)
		SELECT ?, ?, NULL, ?
		WHERE NOT EXISTS (SELECT 1 FROM santa_settings WHERE party_id = ? AND status = 'drawn')
		ON CONFLICT (party_id, member_id) DO NOTHING
	`).bind(viewer.party.id, target.id, Date.now(), viewer.party.id).run();
	if (inserted.meta.changes === 0) {
		const existing = await db.prepare("SELECT 1 AS found FROM santa_participants WHERE party_id = ? AND member_id = ?")
			.bind(viewer.party.id, target.id).first();
		if (!existing) throw apiError(409, lockedMessage);
		return respondWithState(c, viewer);
	}
	return respondWithState(c, viewer, 201);
});

santaRoutes.delete("/participants/:memberId", async (c) => {
	const db = requireDb(c);
	const viewer = await requireViewer(c);
	const targetId = parseMemberId(c.req.param("memberId"));
	if (targetId !== viewer.member?.id && !viewer.admin) throw apiError(403, "Only the organiser can remove other people.");
	assertOpen(await loadSettings(db, viewer.party.id), "Names have already been drawn. The organiser needs to reset the draw before anyone can leave.");

	const removed = await db.prepare(`
		DELETE FROM santa_participants WHERE party_id = ? AND member_id = ?
			AND NOT EXISTS (SELECT 1 FROM santa_settings WHERE party_id = ? AND status = 'drawn')
	`).bind(viewer.party.id, targetId, viewer.party.id).run();
	if (removed.meta.changes === 0) {
		const settings = await loadSettings(db, viewer.party.id);
		assertOpen(settings, "Names have already been drawn. The organiser needs to reset the draw before anyone can leave.");
		throw apiError(404, "That person isn’t taking part in Secret Santa.");
	}
	return respondWithState(c, viewer);
});

santaRoutes.put("/wishlist", async (c) => {
	const db = requireDb(c);
	const viewer = await requireViewer(c);
	const member = requireJoinedMember(viewer);
	const body = await readJsonObject(c, { maxBytes: 8192, invalidMessage: "Your wishlist must be sent as JSON." });
	rejectUnknownKeys(body, ["wishlist"]);
	if (body.wishlist === undefined) throw apiError(400, "Wishlist is required (send null to clear it).");
	const wishlist = optionalText(body.wishlist, "Your wishlist", { max: SANTA_WISHLIST_MAX, multiline: true });
	const updated = await db.prepare("UPDATE santa_participants SET wishlist = ? WHERE party_id = ? AND member_id = ?")
		.bind(wishlist, viewer.party.id, member.id).run();
	if (updated.meta.changes === 0) throw apiError(403, "Join Secret Santa first to write a wishlist.");
	return respondWithState(c, viewer);
});

function parseExclusionPair(first: unknown, second: unknown): [string, string] {
	const memberA = parseMemberId(first, "The first person");
	const memberB = parseMemberId(second, "The second person");
	if (memberA === memberB) throw apiError(400, "Choose two different people.");
	return memberA < memberB ? [memberA, memberB] : [memberB, memberA];
}

async function loadDrawInputs(db: D1Database, partyId: string) {
	const [{ results: participants }, { results: exclusionRows }] = await Promise.all([
		db.prepare(`
			SELECT p.member_id, m.name FROM santa_participants p
			JOIN party_members m ON m.id = p.member_id AND m.party_id = p.party_id
			WHERE p.party_id = ? ORDER BY p.joined_at ASC
		`).bind(partyId).all<{ member_id: string; name: string }>(),
		db.prepare("SELECT member_a, member_b FROM santa_exclusions WHERE party_id = ?")
			.bind(partyId).all<{ member_a: string; member_b: string }>(),
	]);
	const exclusions = exclusionRows.map((row): [string, string] => [row.member_a, row.member_b]);
	return { participants, exclusions };
}

santaRoutes.post("/exclusions", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { maxBytes: 2048 });
	rejectUnknownKeys(body, ["memberA", "memberB"]);
	const [memberA, memberB] = parseExclusionPair(body.memberA, body.memberB);
	const [first, second] = await Promise.all([loadPartyMember(db, party.id, memberA), loadPartyMember(db, party.id, memberB)]);
	assertOpen(await loadSettings(db, party.id), "Names have already been drawn. Reset the draw to change who can’t be paired.");

	// Privacy: nobody may end up with fewer than SANTA_MIN_PARTNERS possible matches, or the
	// organiser could narrow down (or force) who draws whom. Re-checked at draw time too.
	const { participants, exclusions } = await loadDrawInputs(db, party.id);
	const squeezed = underConstrainedParticipants(participants.map((row) => row.member_id), [...exclusions, [memberA, memberB]])
		.filter((id) => id === memberA || id === memberB);
	if (squeezed.length > 0) {
		const names = squeezed.map((id) => (id === first.id ? first.name : second.name));
		throw apiError(409, `To keep matches secret, everyone needs at least ${SANTA_MIN_PARTNERS} people they could draw. `
			+ `${listNames(names)} would have too few. Add more people first, or skip this pair.`);
	}

	const inserted = await db.prepare(`
		INSERT INTO santa_exclusions (party_id, member_a, member_b, created_at)
		SELECT ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM santa_exclusions WHERE party_id = ?) < ?
		ON CONFLICT (party_id, member_a, member_b) DO NOTHING
	`).bind(party.id, memberA, memberB, Date.now(), party.id, SANTA_MAX_EXCLUSIONS).run();
	if (inserted.meta.changes === 0) {
		const existing = await db.prepare("SELECT 1 AS found FROM santa_exclusions WHERE party_id = ? AND member_a = ? AND member_b = ?")
			.bind(party.id, memberA, memberB).first();
		if (!existing) throw apiError(409, `A party can have at most ${SANTA_MAX_EXCLUSIONS} exclusions.`);
		return respondWithState(c, { party, member: await getMember(c, party.id), admin: true });
	}
	return respondWithState(c, { party, member: await getMember(c, party.id), admin: true }, 201);
});

santaRoutes.delete("/exclusions/:memberA/:memberB", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const [memberA, memberB] = parseExclusionPair(c.req.param("memberA"), c.req.param("memberB"));
	assertOpen(await loadSettings(db, party.id), "Names have already been drawn. Reset the draw to change who can’t be paired.");
	const removed = await db.prepare("DELETE FROM santa_exclusions WHERE party_id = ? AND member_a = ? AND member_b = ?")
		.bind(party.id, memberA, memberB).run();
	if (removed.meta.changes === 0) throw apiError(404, "Those two weren’t excluded.");
	return respondWithState(c, { party, member: await getMember(c, party.id), admin: true });
});

santaRoutes.post("/draw", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	assertOpen(await loadSettings(db, party.id), "Names have already been drawn. Reset the draw first if you want to redraw.");

	const { participants, exclusions } = await loadDrawInputs(db, party.id);
	const ids = participants.map((row) => row.member_id);
	const result = drawSecretSanta({
		participants: ids,
		exclusions,
		random: cryptoRandom,
		names: new Map(participants.map((row) => [row.member_id, row.name])),
	});
	if (!result.ok) throw apiError(409, result.reason);
	if (validateAssignments(ids, exclusions, result.assignments)) throw apiError(500, "The draw went wrong. Please try again.");

	const now = Date.now();
	const token = crypto.randomUUID();
	const pairs = JSON.stringify(result.assignments.map((pair) => [pair.giver, pair.receiver]));
	const exclusionKeys = JSON.stringify(exclusions.map(([a, b]) => exclusionKey(a, b)));
	// Only statements guarded by THIS draw's token touch assignments, so a losing concurrent draw
	// (whose status flip matched nothing) can never delete or add rows.
	const ourDraw = "EXISTS (SELECT 1 FROM santa_settings WHERE party_id = ? AND status = 'drawn' AND draw_token = ?)";
	let outcome: D1Result[];
	try {
		outcome = await db.batch([
			db.prepare(`INSERT INTO santa_settings (party_id, status, drawn_at, updated_at) VALUES (?, 'open', NULL, ?)
				ON CONFLICT (party_id) DO NOTHING`).bind(party.id, now),
			// Flip to drawn only if still open and the participants and exclusions are exactly what we drew with.
			db.prepare(`UPDATE santa_settings SET status = 'drawn', drawn_at = ?, draw_token = ?, draw_count = draw_count + 1,
					last_drawn_at = ?, updated_at = ?
				WHERE party_id = ? AND status = 'open'
					AND (SELECT COUNT(*) FROM santa_participants WHERE party_id = ?) = ?
					AND NOT EXISTS (SELECT 1 FROM santa_participants WHERE party_id = ?
						AND member_id NOT IN (SELECT value FROM json_each(?)))
					AND (SELECT COUNT(*) FROM santa_exclusions WHERE party_id = ?) = ?
					AND NOT EXISTS (SELECT 1 FROM santa_exclusions WHERE party_id = ?
						AND member_a || '|' || member_b NOT IN (SELECT value FROM json_each(?)))`)
				.bind(now, token, now, now, party.id, party.id, ids.length, party.id, JSON.stringify(ids),
					party.id, exclusions.length, party.id, exclusionKeys),
			db.prepare(`DELETE FROM santa_assignments WHERE party_id = ? AND ${ourDraw}`).bind(party.id, party.id, token),
			db.prepare(`INSERT INTO santa_assignments (party_id, giver_member_id, receiver_member_id, revealed_at, created_at)
				SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), NULL, ? FROM json_each(?)
				WHERE ${ourDraw}`).bind(party.id, now, pairs, party.id, token),
		]);
	} catch {
		throw apiError(409, "Something changed while drawing names. Please try again.");
	}
	if (outcome[1].meta.changes !== 1) {
		const settings = await loadSettings(db, party.id);
		assertOpen(settings, "Names have just been drawn by someone else on the organiser link.");
		throw apiError(409, "Someone joined or left, or the pairs changed, while the names were being drawn. Please try again.");
	}
	return respondWithState(c, { party, member: await getMember(c, party.id), admin: true });
});

santaRoutes.post("/reset", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	await db.batch([
		db.prepare("DELETE FROM santa_assignments WHERE party_id = ?").bind(party.id),
		db.prepare("UPDATE santa_settings SET status = 'open', drawn_at = NULL, draw_token = NULL, updated_at = ? WHERE party_id = ?")
			.bind(Date.now(), party.id),
	]);
	return respondWithState(c, { party, member: await getMember(c, party.id), admin: true });
});

santaRoutes.post("/reveal", async (c) => {
	const db = requireDb(c);
	const viewer = await requireViewer(c);
	const member = requireJoinedMember(viewer);
	const settings = await loadSettings(db, viewer.party.id);
	if (settings.status !== "drawn") throw apiError(409, "Names haven’t been drawn yet.");
	const participating = await db.prepare("SELECT 1 AS found FROM santa_participants WHERE party_id = ? AND member_id = ?")
		.bind(viewer.party.id, member.id).first();
	if (!participating) throw apiError(403, "You’re not taking part in this Secret Santa.");
	const updated = await db.prepare(`
		UPDATE santa_assignments SET revealed_at = COALESCE(revealed_at, ?)
		WHERE party_id = ? AND giver_member_id = ?
			AND EXISTS (SELECT 1 FROM santa_participants WHERE party_id = ? AND member_id = receiver_member_id)
	`).bind(Date.now(), viewer.party.id, member.id, viewer.party.id).run();
	if (updated.meta.changes === 0) {
		throw apiError(409, "Your match has left the party since the draw. Ask the organiser to reset and redraw.");
	}
	return respondWithState(c, viewer);
});
