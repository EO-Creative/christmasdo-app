/**
 * Guests & RSVP. Mounted at /api/parties/:partyId/guests.
 *
 *   GET  /                    members (or organiser): guest list with RSVP fields + summary
 *   PUT  /me                  member: update own RSVP, plus-ones, dietary tags and notes
 *   POST /                    organiser: add a guest by name (no browser; claimable later)
 *   PUT  /:memberId           organiser: edit any guest's name / RSVP details
 *   GET  /unclaimed           public: [{ id, name }] of device-less rows still claimable (never claimed,
 *                             or re-opened by the organiser)
 *   POST /:memberId/claim     a browser that has not joined binds itself to a claimable guest row
 *   POST /:memberId/unlink    organiser: detach every device from a guest row (the row and RSVP stay);
 *                             { reopen: true } also makes the name claimable and clears their own notes
 *   GET  /export.csv          organiser: CSV of name, RSVP, plus-ones, dietary needs and notes
 *
 * Privacy: dietary and accessibility notes are returned only to the organiser and to the guest
 * themselves, and a note the organiser wrote is never returned to the guest. Removing a guest uses the
 * existing DELETE /api/parties/:partyId/members/:memberId (self-leave of an organiser-added row unlinks).
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { hasDeviceSql, isOnApp, onAppSql } from "../lib/members.ts";
import { getSessionUser } from "../lib/auth.ts";
import { getMember, isAdmin, requireAdmin, requireBrowserId, requireMember, requireParty } from "../lib/party-auth.ts";
import {
	MAX_PARTY_MEMBERS, toMemberDto, unlinkMemberDevices, type PartyMemberRow, type PartyRow,
} from "../lib/parties.ts";
import { isValidUuid, optionalText, requiredText } from "../lib/validation.ts";
import {
	DIETARY_TAGS, MAX_GUEST_NOTE_LENGTH, MAX_PLUS_ONES, dietaryLabels, isDietaryTag, isRsvpStatus, parseDietary,
	rsvpLabels, serialiseDietary, summariseGuests, toCsv, type DietaryTag, type GuestSummary, type RsvpStatus,
} from "../../shared/guests.ts";

export const guestRoutes = new Hono<AppEnv>();

/** A `party_members` row including the columns added by migrations/0006_guests_rsvp.sql. */
export interface GuestRow extends PartyMemberRow {
	rsvp: RsvpStatus;
	dietary: string | null;
	dietary_notes: string | null;
	accessibility_notes: string | null;
	plus_ones: number;
	rsvp_updated_at: number | null;
	added_by_organiser: 0 | 1;
	dietary_notes_by_organiser: 0 | 1;
	accessibility_notes_by_organiser: 0 | 1;
	/** 0012: 1 while a device-less row may be picked from the invite link. */
	claimable: 0 | 1;
	/** 1 when an extra device is linked (member_devices). */
	has_device: 0 | 1;
}

export type GuestNoteKind = "dietary" | "accessibility";

export interface GuestDto {
	id: string;
	name: string;
	rsvp: RsvpStatus;
	plusOnes: number;
	dietary: DietaryTag[];
	rsvpUpdatedAt: number | null;
	/** True once a browser is linked (they joined or claimed the row); false for organiser-added guests. */
	onApp: boolean;
	isMe: boolean;
	/** True for rows the organiser added by name (they may since have been claimed). */
	addedByOrganiser: boolean;
	/** Present only for the organiser and for the guest themselves (minus organiser-written notes). */
	dietaryNotes?: string | null;
	accessibilityNotes?: string | null;
	/** The guest's own view only: which notes the organiser recorded (hidden from the guest). */
	organiserNoted?: GuestNoteKind[];
	/** Organiser only: a device-less name anyone can pick from the invite link ("I'm <name>"). */
	claimable?: boolean;
}

export interface GuestListResponse {
	guests: GuestDto[];
	summary: GuestSummary;
	/** True when the caller can see every guest's private notes (the organiser). */
	canSeeNotes: boolean;
}

const GUEST_COLUMNS = `id, party_id, browser_id, name, created_at, rsvp, dietary, dietary_notes, accessibility_notes,
	plus_ones, rsvp_updated_at, added_by_organiser, dietary_notes_by_organiser, accessibility_notes_by_organiser, claimable,
	user_id, ${hasDeviceSql()} AS has_device`;

function toGuestDto(row: GuestRow, viewer: { memberId?: string; admin: boolean }): GuestDto {
	const isMe = row.id === viewer.memberId;
	const dto: GuestDto = {
		id: row.id,
		name: row.name,
		rsvp: row.rsvp,
		plusOnes: row.plus_ones,
		dietary: parseDietary(row.dietary),
		rsvpUpdatedAt: row.rsvp_updated_at,
		onApp: isOnApp(row),
		isMe,
		addedByOrganiser: row.added_by_organiser === 1,
	};
	if (viewer.admin) {
		dto.dietaryNotes = row.dietary_notes;
		dto.accessibilityNotes = row.accessibility_notes;
		dto.claimable = !dto.onApp && row.claimable === 1;
	} else if (isMe) {
		// Anyone with the link can claim an organiser-added row, so notes the organiser wrote stay
		// organiser-only; the guest just learns that something was noted.
		const hidden: GuestNoteKind[] = [];
		if (row.dietary_notes !== null && row.dietary_notes_by_organiser === 1) hidden.push("dietary");
		if (row.accessibility_notes !== null && row.accessibility_notes_by_organiser === 1) hidden.push("accessibility");
		dto.dietaryNotes = hidden.includes("dietary") ? null : row.dietary_notes;
		dto.accessibilityNotes = hidden.includes("accessibility") ? null : row.accessibility_notes;
		dto.organiserNoted = hidden;
	}
	return dto;
}

async function listGuestRows(db: D1Database, partyId: string): Promise<GuestRow[]> {
	const { results } = await db.prepare(
		`SELECT ${GUEST_COLUMNS} FROM party_members WHERE party_id = ? ORDER BY created_at ASC, id ASC LIMIT ?`,
	).bind(partyId, MAX_PARTY_MEMBERS).all<GuestRow>();
	return results;
}

function summarise(rows: readonly GuestRow[]): GuestSummary {
	return summariseGuests(rows.map((row) => ({ rsvp: row.rsvp, plusOnes: row.plus_ones, dietary: parseDietary(row.dietary) })));
}

function requireMemberId(c: Context<AppEnv>): string {
	const memberId = c.req.param("memberId");
	if (!isValidUuid(memberId)) throw apiError(400, "The guest id is invalid.");
	return memberId;
}

type GuestColumns = Partial<Pick<GuestRow, "name" | "rsvp" | "dietary" | "dietary_notes" | "accessibility_notes" | "plus_ones">>;

const rsvpFields = ["rsvp", "plusOnes", "dietary", "dietaryNotes", "accessibilityNotes"] as const;

/** Parses the RSVP fields present in `body` (and `name` when allowed). Throws 400 for invalid values. */
export function parseGuestFields(body: Record<string, unknown>, { allowName }: { allowName: boolean }): GuestColumns {
	rejectUnknownKeys(body, allowName ? [...rsvpFields, "name"] : rsvpFields);
	const columns: GuestColumns = {};
	if (allowName && body.name !== undefined) columns.name = requiredText(body.name, "Name", { max: 60 });
	if (body.rsvp !== undefined) {
		if (!isRsvpStatus(body.rsvp)) throw apiError(400, "RSVP must be yes, maybe, no or pending.");
		columns.rsvp = body.rsvp;
	}
	if (body.plusOnes !== undefined) {
		const value = body.plusOnes;
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_PLUS_ONES) {
			throw apiError(400, `Plus-ones must be a whole number from 0 to ${MAX_PLUS_ONES}.`);
		}
		columns.plus_ones = value;
	}
	if (body.dietary !== undefined) {
		const value = body.dietary;
		if (value === null) {
			columns.dietary = null;
		} else {
			if (!Array.isArray(value) || value.length > DIETARY_TAGS.length) throw apiError(400, "Dietary needs must be a list of options.");
			const tags: DietaryTag[] = [];
			for (const tag of value) {
				if (!isDietaryTag(tag)) throw apiError(400, "Choose dietary needs from the list (use the notes for anything else).");
				tags.push(tag);
			}
			columns.dietary = serialiseDietary(tags);
		}
	}
	if (body.dietaryNotes !== undefined) {
		columns.dietary_notes = optionalText(body.dietaryNotes, "Allergy and dietary notes", { max: MAX_GUEST_NOTE_LENGTH });
	}
	if (body.accessibilityNotes !== undefined) {
		columns.accessibility_notes = optionalText(body.accessibilityNotes, "Accessibility notes", { max: MAX_GUEST_NOTE_LENGTH });
	}
	return columns;
}

const noteFlagColumns = {
	dietary_notes: "dietary_notes_by_organiser",
	accessibility_notes: "accessibility_notes_by_organiser",
} as const;

/**
 * Applies parsed columns to one member of the party. `writer` records who wrote any notes: the guest's
 * own write clears the organiser flag; an organiser write sets it only when the note actually changes
 * (so re-saving a guest's own note from the edit form keeps it visible to them). A new name must be
 * unique in the party (checked in the same statement). Returns the updated row, or undefined when the
 * member is missing or the name is taken.
 */
async function updateGuest(
	db: D1Database, partyId: string, memberId: string, columns: GuestColumns, writer: "member" | "organiser",
): Promise<GuestRow | undefined> {
	const entries = Object.entries(columns) as [keyof GuestColumns, string | number | null][];
	if (entries.length === 0) throw apiError(400, "Nothing to update.");
	// Column names come from parseGuestFields' fixed set, never from the request. SET expressions see
	// the row's values from before the update, so the CASEs compare against the old values.
	const assignments: string[] = [];
	const setValues: (string | number | null)[] = [];
	for (const [column, value] of entries) {
		assignments.push(`${column} = ?`);
		setValues.push(value);
		if (column === "dietary_notes" || column === "accessibility_notes") {
			const flag = noteFlagColumns[column];
			if (writer === "member") {
				assignments.push(`${flag} = 0`);
			} else {
				assignments.push(`${flag} = CASE WHEN ${column} IS ? THEN ${flag} ELSE 1 END`);
				setValues.push(value);
			}
		}
	}
	if (columns.rsvp !== undefined) {
		assignments.push("rsvp_updated_at = CASE WHEN rsvp IS ? THEN rsvp_updated_at ELSE ? END");
		setValues.push(columns.rsvp, Date.now());
	}
	const where = ["id = ?", "party_id = ?"];
	const whereValues: string[] = [memberId, partyId];
	if (columns.name !== undefined) {
		where.push("NOT EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND name = ? COLLATE NOCASE AND id <> ?)");
		whereValues.push(partyId, columns.name, memberId);
	}
	const row = await db.prepare(
		`UPDATE party_members SET ${assignments.join(", ")} WHERE ${where.join(" AND ")} RETURNING ${GUEST_COLUMNS}`,
	).bind(...setValues, ...whereValues).first<GuestRow>();
	return row ?? undefined;
}

/** The stored spelling of a member name that matches `name` ignoring case (other than `exceptId`). */
async function findNamesake(db: D1Database, partyId: string, name: string, exceptId?: string): Promise<string | undefined> {
	const stored = await db.prepare("SELECT name FROM party_members WHERE party_id = ? AND name = ? COLLATE NOCASE AND id IS NOT ? LIMIT 1")
		.bind(partyId, name, exceptId ?? null).first<string>("name");
	return stored ?? undefined;
}

async function memberExists(db: D1Database, partyId: string, memberId: string): Promise<boolean> {
	return Boolean(await db.prepare("SELECT 1 FROM party_members WHERE id = ? AND party_id = ?").bind(memberId, partyId).first());
}

guestRoutes.get("/", async (c) => {
	const partyId = c.req.param("partyId")!;
	const party = await requireParty(c, partyId);
	const [member, admin] = await Promise.all([getMember(c, party.id), isAdmin(c, party)]);
	if (!member && !admin) throw apiError(403, "Join this party first.");
	const rows = await listGuestRows(requireDb(c), party.id);
	noStore(c);
	const body: GuestListResponse = {
		guests: rows.map((row) => toGuestDto(row, { memberId: member?.id, admin })),
		summary: summarise(rows),
		canSeeNotes: admin,
	};
	return c.json(body);
});

guestRoutes.get("/unclaimed", async (c) => {
	const party = await requireParty(c, c.req.param("partyId")!);
	const { results } = await requireDb(c).prepare(
		// Only rows nobody has ever claimed (or the organiser re-opened): a row someone left stays closed,
		// so the next visitor can't pick up their RSVP, notes, budget or Secret Santa match.
		`SELECT m.id, m.name FROM party_members m WHERE m.party_id = ? AND m.claimable = 1 AND NOT ${onAppSql("m")}
		ORDER BY m.name COLLATE NOCASE ASC, m.id ASC LIMIT ?`,
	).bind(party.id, MAX_PARTY_MEMBERS).all<Pick<PartyMemberRow, "id" | "name">>();
	noStore(c);
	return c.json({ guests: results.map(toMemberDto) });
});

function csvFilename(party: Pick<PartyRow, "name">): string {
	const slug = party.name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
	return `${slug || "party"}-guest-list.csv`;
}

guestRoutes.get("/export.csv", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const rows = await listGuestRows(requireDb(c), party.id);
	const csv = toCsv([
		["Name", "RSVP", "Plus-ones", "Dietary needs", "Allergy and dietary notes", "Accessibility notes", "Using the app"],
		...rows.map((row) => [
			row.name,
			rsvpLabels[row.rsvp],
			row.plus_ones,
			parseDietary(row.dietary).map((tag) => dietaryLabels[tag]).join("; "),
			row.dietary_notes,
			row.accessibility_notes,
			isOnApp(row) ? "Yes" : "No",
		]),
	]);
	noStore(c);
	// A UTF-8 byte order mark so spreadsheet apps read accented names correctly.
	return c.body(`\uFEFF${csv}`, 200, {
		"Content-Type": "text/csv; charset=utf-8",
		"Content-Disposition": `attachment; filename="${csvFilename(party)}"`,
		"X-Content-Type-Options": "nosniff",
	});
});

guestRoutes.put("/me", async (c) => {
	const member = await requireMember(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Your RSVP must be sent as JSON." });
	const columns = parseGuestFields(body, { allowName: false });
	const row = await updateGuest(requireDb(c), member.party_id, member.id, columns, "member");
	if (!row) throw apiError(404, "You are no longer part of this party.");
	noStore(c);
	return c.json({ guest: toGuestDto(row, { memberId: member.id, admin: false }) });
});

guestRoutes.post("/", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Guest details must be sent as JSON." });
	const columns = parseGuestFields(body, { allowName: true });
	if (columns.name === undefined) throw apiError(400, "Name is required.");

	const now = Date.now();
	const id = crypto.randomUUID();
	const rsvp = columns.rsvp ?? "pending";
	// One statement: respects the member cap and name uniqueness without a check-then-insert race.
	const row = await db.prepare(`
		INSERT INTO party_members (id, party_id, browser_id, name, created_at, rsvp, dietary, dietary_notes,
			accessibility_notes, plus_ones, rsvp_updated_at, added_by_organiser, dietary_notes_by_organiser,
			accessibility_notes_by_organiser)
		SELECT ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?
		WHERE (SELECT COUNT(*) FROM party_members WHERE party_id = ?) < ?
			AND NOT EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND name = ? COLLATE NOCASE)
		RETURNING ${GUEST_COLUMNS}
	`).bind(
		id, party.id, columns.name, now, rsvp, columns.dietary ?? null, columns.dietary_notes ?? null,
		columns.accessibility_notes ?? null, columns.plus_ones ?? 0, rsvp === "pending" ? null : now,
		columns.dietary_notes ? 1 : 0, columns.accessibility_notes ? 1 : 0,
		party.id, MAX_PARTY_MEMBERS, party.id, columns.name,
	).first<GuestRow>();
	if (!row) {
		const duplicate = await findNamesake(db, party.id, columns.name);
		if (duplicate) throw apiError(409, `${duplicate} is already on the guest list.`);
		throw apiError(409, `This party is full (${MAX_PARTY_MEMBERS} people).`);
	}
	noStore(c);
	return c.json({ guest: toGuestDto(row, { admin: true }) }, 201);
});

guestRoutes.put("/:memberId", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const memberId = requireMemberId(c);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Guest details must be sent as JSON." });
	const columns = parseGuestFields(body, { allowName: true });
	const db = requireDb(c);
	const row = await updateGuest(db, party.id, memberId, columns, "organiser");
	if (!row) {
		if (!(await memberExists(db, party.id, memberId))) throw apiError(404, "That person is not part of this party.");
		const stored = columns.name === undefined ? undefined : await findNamesake(db, party.id, columns.name, memberId);
		throw apiError(409, `${stored ?? columns.name ?? "That name"} is already on the guest list.`);
	}
	const caller = await getMember(c, party.id);
	noStore(c);
	return c.json({ guest: toGuestDto(row, { memberId: caller?.id, admin: true }) });
});

guestRoutes.post("/:memberId/claim", async (c) => {
	const db = requireDb(c);
	const browserId = requireBrowserId(c);
	const party = await requireParty(c, c.req.param("partyId")!);
	const memberId = requireMemberId(c);
	if (await getMember(c, party.id)) throw apiError(409, "You have already joined this party on this device.");
	// Signed in: the claimed row also belongs to the account (any of its devices is this guest).
	const user = await getSessionUser(c);

	let claimed: Pick<PartyMemberRow, "id" | "name"> | null;
	try {
		// Atomic: only a claimable row with no device or account, and only if this browser still has no
		// membership. Claiming closes the row for good (claimable = 0); only the organiser can re-open it.
		claimed = await db.prepare(`
			UPDATE party_members SET browser_id = ?, user_id = ?, claimable = 0
			WHERE id = ? AND party_id = ? AND browser_id IS NULL AND user_id IS NULL AND claimable = 1
				AND NOT EXISTS (SELECT 1 FROM member_devices WHERE member_id = party_members.id)
				AND NOT EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND browser_id = ?)
				AND NOT EXISTS (SELECT 1 FROM member_devices WHERE party_id = ? AND browser_id = ?)
			RETURNING id, name
		`).bind(browserId, user?.id ?? null, memberId, party.id, party.id, browserId, party.id, browserId)
			.first<Pick<PartyMemberRow, "id" | "name">>();
	} catch (error) {
		// UNIQUE (party_id, browser_id) or (party_id, user_id): this browser or account joined
		// concurrently. Anything else is a real failure.
		if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) {
			throw apiError(409, "You have already joined this party on this device.");
		}
		throw error;
	}
	if (!claimed) {
		if (!(await memberExists(db, party.id, memberId))) throw apiError(404, "That name is no longer on the guest list.");
		throw apiError(409, "Someone has already claimed that name. Join with your own name instead.");
	}
	noStore(c);
	return c.json({ member: toMemberDto(claimed) });
});

guestRoutes.post("/:memberId/unlink", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const memberId = requireMemberId(c);
	const raw = await c.req.text();
	let reopen = false;
	if (raw.trim()) {
		const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Unlink options must be sent as JSON." });
		rejectUnknownKeys(body, ["reopen"]);
		if (body.reopen !== undefined && typeof body.reopen !== "boolean") throw apiError(400, "reopen must be true or false.");
		reopen = body.reopen === true;
	}
	const db = requireDb(c);
	const target = await db.prepare("SELECT name FROM party_members WHERE id = ? AND party_id = ?")
		.bind(memberId, party.id).first<{ name: string }>();
	if (!target) throw apiError(404, "That person is not part of this party.");
	// Detaches every device; `reopen` lets someone else pick the name and clears the member's own notes.
	if (!(await unlinkMemberDevices(db, party.id, memberId, { reopen }))) {
		throw apiError(409, `${target.name} is in the drawn Secret Santa, so their device can’t be unlinked. Reset the draw first.`);
	}
	const row = await db.prepare(`SELECT ${GUEST_COLUMNS} FROM party_members WHERE id = ? AND party_id = ?`)
		.bind(memberId, party.id).first<GuestRow>();
	if (!row) throw apiError(404, "That person is not part of this party.");
	const caller = await getMember(c, party.id);
	noStore(c);
	return c.json({ guest: toGuestDto(row, { memberId: caller?.id, admin: true }) });
});
