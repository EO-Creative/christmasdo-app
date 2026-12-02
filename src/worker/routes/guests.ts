/**
 * Guests & RSVP. Mounted at /api/parties/:partyId/guests.
 *
 *   GET  /                    members (or organiser): guest list with RSVP fields + summary
 *   PUT  /me                  member: update own RSVP, plus-ones, dietary tags and notes
 *   POST /                    organiser: add a guest by name (no browser; claimable later)
 *   PUT  /:memberId           organiser: edit any guest's name / RSVP details
 *   GET  /unclaimed           public: [{ id, name }] of organiser-added guests nobody has claimed yet
 *   POST /:memberId/claim     a browser that has not joined binds itself to an unclaimed guest row
 *   GET  /export.csv          organiser: CSV of name, RSVP, plus-ones, dietary needs and notes
 *
 * Privacy: dietary and accessibility notes are returned only to the organiser and to the guest
 * themselves. Removing a guest uses the existing DELETE /api/parties/:partyId/members/:memberId.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getMember, isAdmin, requireAdmin, requireBrowserId, requireMember, requireParty } from "../lib/party-auth.ts";
import { MAX_PARTY_MEMBERS, toMemberDto, type PartyMemberRow, type PartyRow } from "../lib/parties.ts";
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
}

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
	/** Present only for the organiser and for the guest themselves. */
	dietaryNotes?: string | null;
	accessibilityNotes?: string | null;
}

export interface GuestListResponse {
	guests: GuestDto[];
	summary: GuestSummary;
	/** True when the caller can see every guest's private notes (the organiser). */
	canSeeNotes: boolean;
}

const GUEST_COLUMNS = `id, party_id, browser_id, name, created_at, rsvp, dietary, dietary_notes, accessibility_notes,
	plus_ones, rsvp_updated_at`;

function toGuestDto(row: GuestRow, viewer: { memberId?: string; admin: boolean }): GuestDto {
	const isMe = row.id === viewer.memberId;
	const dto: GuestDto = {
		id: row.id,
		name: row.name,
		rsvp: row.rsvp,
		plusOnes: row.plus_ones,
		dietary: parseDietary(row.dietary),
		rsvpUpdatedAt: row.rsvp_updated_at,
		onApp: row.browser_id !== null,
		isMe,
	};
	if (viewer.admin || isMe) {
		dto.dietaryNotes = row.dietary_notes;
		dto.accessibilityNotes = row.accessibility_notes;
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

/** Applies parsed columns to one member of the party; returns the updated row or undefined if missing. */
async function updateGuest(db: D1Database, partyId: string, memberId: string, columns: GuestColumns): Promise<GuestRow | undefined> {
	const entries = Object.entries(columns) as [keyof GuestColumns, string | number | null][];
	if (entries.length === 0) throw apiError(400, "Nothing to update.");
	// Column names come from parseGuestFields' fixed set, never from the request.
	const assignments = entries.map(([column]) => `${column} = ?`);
	const values = entries.map(([, value]) => value);
	if (columns.rsvp !== undefined) {
		assignments.push("rsvp_updated_at = ?");
		values.push(Date.now());
	}
	const row = await db.prepare(
		`UPDATE party_members SET ${assignments.join(", ")} WHERE id = ? AND party_id = ? RETURNING ${GUEST_COLUMNS}`,
	).bind(...values, memberId, partyId).first<GuestRow>();
	return row ?? undefined;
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
		"SELECT id, name FROM party_members WHERE party_id = ? AND browser_id IS NULL ORDER BY name COLLATE NOCASE ASC, id ASC LIMIT ?",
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
			row.browser_id === null ? "No" : "Yes",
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
	const row = await updateGuest(requireDb(c), member.party_id, member.id, columns);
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

	const duplicate = await db.prepare("SELECT 1 FROM party_members WHERE party_id = ? AND name = ? COLLATE NOCASE")
		.bind(party.id, columns.name).first();
	if (duplicate) throw apiError(409, `${columns.name} is already on the guest list.`);

	const now = Date.now();
	const id = crypto.randomUUID();
	const rsvp = columns.rsvp ?? "pending";
	const row = await db.prepare(`
		INSERT INTO party_members (id, party_id, browser_id, name, created_at, rsvp, dietary, dietary_notes,
			accessibility_notes, plus_ones, rsvp_updated_at)
		SELECT ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM party_members WHERE party_id = ?) < ?
		RETURNING ${GUEST_COLUMNS}
	`).bind(
		id, party.id, columns.name, now, rsvp, columns.dietary ?? null, columns.dietary_notes ?? null,
		columns.accessibility_notes ?? null, columns.plus_ones ?? 0, rsvp === "pending" ? null : now,
		party.id, MAX_PARTY_MEMBERS,
	).first<GuestRow>();
	if (!row) throw apiError(409, `This party is full (${MAX_PARTY_MEMBERS} people).`);
	noStore(c);
	return c.json({ guest: toGuestDto(row, { admin: true }) }, 201);
});

guestRoutes.put("/:memberId", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const memberId = requireMemberId(c);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Guest details must be sent as JSON." });
	const columns = parseGuestFields(body, { allowName: true });
	const db = requireDb(c);
	if (columns.name !== undefined) {
		const duplicate = await db.prepare("SELECT 1 FROM party_members WHERE party_id = ? AND name = ? COLLATE NOCASE AND id <> ?")
			.bind(party.id, columns.name, memberId).first();
		if (duplicate) throw apiError(409, `${columns.name} is already on the guest list.`);
	}
	const row = await updateGuest(db, party.id, memberId, columns);
	if (!row) throw apiError(404, "That person is not part of this party.");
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

	let claimed: Pick<PartyMemberRow, "id" | "name"> | null;
	try {
		// Atomic: only an unclaimed row, and only if this browser still has no membership.
		claimed = await db.prepare(`
			UPDATE party_members SET browser_id = ?
			WHERE id = ? AND party_id = ? AND browser_id IS NULL
				AND NOT EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND browser_id = ?)
			RETURNING id, name
		`).bind(browserId, memberId, party.id, party.id, browserId).first<Pick<PartyMemberRow, "id" | "name">>();
	} catch {
		throw apiError(409, "You have already joined this party on this device.");
	}
	if (!claimed) {
		const exists = await db.prepare("SELECT 1 FROM party_members WHERE id = ? AND party_id = ?").bind(memberId, party.id).first();
		if (!exists) throw apiError(404, "That name is no longer on the guest list.");
		throw apiError(409, "Someone has already claimed that name. Join with your own name instead.");
	}
	noStore(c);
	return c.json({ member: toMemberDto(claimed) });
});
