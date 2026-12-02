/**
 * Parties and party membership. Mounted at /api/parties.
 *
 *   POST   /api/parties                          create (returns the admin token once)
 *   GET    /api/parties/:partyId                 party, members, me, isAdmin
 *   PATCH  /api/parties/:partyId                 organiser-only partial update
 *   POST   /api/parties/:partyId/members         join / rename (idempotent per browser)
 *   DELETE /api/parties/:partyId/members/:memberId  organiser, or the member themselves
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import {
	generateAdminToken, getMember, hashToken, isAdmin, requireAdmin, requireBrowserId, requireParty,
} from "../lib/party-auth.ts";
import { MAX_PARTY_MEMBERS, toMemberDto, toPartyDto, type PartyMemberRow, type PartyRow } from "../lib/parties.ts";
import {
	isLatitude, isLongitude, isValidIsoDate, isValidTime, isValidUuid, optionalText, requiredText,
} from "../lib/validation.ts";

export const partyRoutes = new Hono<AppEnv>();

export const MAX_BUDGET_PER_HEAD_PENCE = 1_000_000;

/** Editable party columns. */
type PartyDetails = Pick<PartyRow,
	"name" | "event_date" | "start_time" | "area_label" | "area_lat" | "area_lon" | "budget_per_head_pence" | "currency" | "notes">;

/** JSON field → column + parser. Parsers throw a 400 `{ error }` for invalid input. */
const detailFields: { [Key in keyof PartyDetails]: { field: string; parse: (value: unknown) => PartyDetails[Key] } } = {
	name: { field: "name", parse: (value) => requiredText(value, "Party name", { max: 100 }) },
	event_date: {
		field: "eventDate",
		parse: (value) => {
			if (value === undefined || value === null || value === "") return null;
			if (!isValidIsoDate(value)) throw apiError(400, "Choose a valid party date (YYYY-MM-DD).");
			return value;
		},
	},
	start_time: {
		field: "startTime",
		parse: (value) => {
			if (value === undefined || value === null || value === "") return null;
			if (!isValidTime(value)) throw apiError(400, "Choose a valid start time (HH:MM, 24-hour).");
			return value;
		},
	},
	area_label: { field: "areaLabel", parse: (value) => optionalText(value, "Area", { max: 200 }) },
	area_lat: {
		field: "areaLat",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (!isLatitude(value)) throw apiError(400, "The area has an invalid latitude.");
			return value;
		},
	},
	area_lon: {
		field: "areaLon",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (!isLongitude(value)) throw apiError(400, "The area has an invalid longitude.");
			return value;
		},
	},
	budget_per_head_pence: {
		field: "budgetPerHeadPence",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_BUDGET_PER_HEAD_PENCE) {
				throw apiError(400, "Budget per head must be a whole number of pence between 0 and 1,000,000.");
			}
			return value;
		},
	},
	currency: {
		field: "currency",
		parse: (value) => {
			if (value === undefined || value === null) return "GBP";
			if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) throw apiError(400, "Currency must be a three-letter ISO code such as GBP.");
			return value;
		},
	},
	notes: { field: "notes", parse: (value) => optionalText(value, "Notes", { max: 1000, multiline: true }) },
};
const detailColumns = Object.keys(detailFields) as (keyof PartyDetails)[];
const detailFieldNames = detailColumns.map((column) => detailFields[column].field);

function parseDetail<Key extends keyof PartyDetails>(column: Key, body: Record<string, unknown>): PartyDetails[Key] {
	return detailFields[column].parse(body[detailFields[column].field]);
}

/** Cross-field rules, checked on the final (merged) state. */
function assertCoherentDetails(details: PartyDetails): void {
	if ((details.area_lat === null) !== (details.area_lon === null)) {
		throw apiError(400, "Provide both latitude and longitude for the area, or neither.");
	}
	if (details.area_lat !== null && details.area_label === null) {
		throw apiError(400, "An area with coordinates also needs a name.");
	}
}

async function listMembers(db: D1Database, partyId: string): Promise<Pick<PartyMemberRow, "id" | "name">[]> {
	const { results } = await db.prepare(
		"SELECT id, name FROM party_members WHERE party_id = ? ORDER BY created_at ASC, rowid ASC LIMIT ?",
	).bind(partyId, MAX_PARTY_MEMBERS).all<Pick<PartyMemberRow, "id" | "name">>();
	return results;
}

partyRoutes.post("/", async (c) => {
	const db = requireDb(c);
	const browserId = requireBrowserId(c);
	const body = await readJsonObject(c, { invalidMessage: "Party details must be valid JSON." });
	rejectUnknownKeys(body, [...detailFieldNames, "organiserName"]);

	const details = Object.fromEntries(detailColumns.map((column) => [column, parseDetail(column, body)])) as PartyDetails;
	assertCoherentDetails(details);
	const organiserName = requiredText(body.organiserName, "Your name", { max: 60 });

	const adminToken = generateAdminToken();
	const now = Date.now();
	const party: PartyRow = {
		id: crypto.randomUUID(),
		...details,
		admin_token_hash: await hashToken(adminToken),
		active_search_id: null,
		created_at: now,
		updated_at: now,
	};
	const member: PartyMemberRow = {
		id: crypto.randomUUID(), party_id: party.id, browser_id: browserId, name: organiserName, created_at: now,
	};

	try {
		await db.batch([
			db.prepare(`INSERT INTO parties (id, name, event_date, start_time, area_label, area_lat, area_lon,
				budget_per_head_pence, currency, notes, admin_token_hash, active_search_id, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`).bind(
				party.id, party.name, party.event_date, party.start_time, party.area_label, party.area_lat, party.area_lon,
				party.budget_per_head_pence, party.currency, party.notes, party.admin_token_hash, party.created_at, party.updated_at,
			),
			db.prepare("INSERT INTO party_members (id, party_id, browser_id, name, created_at) VALUES (?, ?, ?, ?, ?)")
				.bind(member.id, member.party_id, member.browser_id, member.name, member.created_at),
		]);
	} catch {
		throw apiError(503, "Could not create the party. Please try again.");
	}
	noStore(c);
	return c.json({ party: toPartyDto(party), adminToken, member: toMemberDto(member) }, 201);
});

partyRoutes.get("/:partyId", async (c) => {
	const party = await requireParty(c, c.req.param("partyId"));
	const [members, me, admin] = await Promise.all([
		listMembers(requireDb(c), party.id),
		getMember(c, party.id),
		isAdmin(c, party),
	]);
	noStore(c);
	return c.json({
		party: toPartyDto(party),
		members: members.map(toMemberDto),
		me: me ? toMemberDto(me) : null,
		isAdmin: admin,
	});
});

partyRoutes.patch("/:partyId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId"));
	const body = await readJsonObject(c, { invalidMessage: "Party details must be valid JSON." });
	rejectUnknownKeys(body, [...detailFieldNames, "activeSearchId"]);

	const changed = detailColumns.filter((column) => body[detailFields[column].field] !== undefined);
	const updates: Partial<PartyDetails> = {};
	for (const column of changed) Object.assign(updates, { [column]: parseDetail(column, body) });
	const merged: PartyDetails = { ...party, ...updates };
	assertCoherentDetails(merged);

	const assignments: string[] = changed.map((column) => `${column} = ?`);
	const values: (string | number | null)[] = changed.map((column) => merged[column]);
	if (body.activeSearchId !== undefined) {
		if (body.activeSearchId !== null) {
			if (!isValidUuid(body.activeSearchId)) throw apiError(400, "The venue search id is invalid.");
			const linked = await db.prepare("SELECT id FROM searches WHERE id = ? AND party_id = ?")
				.bind(body.activeSearchId, party.id).first();
			if (!linked) throw apiError(404, "That venue search does not belong to this party.");
		}
		assignments.push("active_search_id = ?");
		values.push(body.activeSearchId);
	}
	if (assignments.length === 0) throw apiError(400, "Nothing to update.");

	const now = Date.now();
	const updated = await db.prepare(
		// Column names come from the fixed detailFields table above, never from the request.
		`UPDATE parties SET ${assignments.join(", ")}, updated_at = ? WHERE id = ? RETURNING *`,
	).bind(...values, now, party.id).first<PartyRow>();
	if (!updated) throw apiError(404, "This party could not be found.");
	noStore(c);
	return c.json({ party: toPartyDto(updated) });
});

partyRoutes.post("/:partyId/members", async (c) => {
	const db = requireDb(c);
	const browserId = requireBrowserId(c);
	const party = await requireParty(c, c.req.param("partyId"));
	const body = await readJsonObject(c, { maxBytes: 2048, invalidMessage: "Your name must be sent as JSON." });
	rejectUnknownKeys(body, ["name"]);
	const name = requiredText(body.name, "Your name", { max: 60 });

	const newId = crypto.randomUUID();
	// Insert (respecting the member cap) or rename this browser's existing membership, atomically.
	const member = await db.prepare(`
		INSERT INTO party_members (id, party_id, browser_id, name, created_at)
		SELECT ?, ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM party_members WHERE party_id = ?) < ?
			OR EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND browser_id = ?)
		ON CONFLICT (party_id, browser_id) DO UPDATE SET name = excluded.name
		RETURNING id, name
	`).bind(newId, party.id, browserId, name, Date.now(), party.id, MAX_PARTY_MEMBERS, party.id, browserId)
		.first<Pick<PartyMemberRow, "id" | "name">>();
	if (!member) throw apiError(409, `This party is full (${MAX_PARTY_MEMBERS} people).`);
	noStore(c);
	return c.json({ member: toMemberDto(member) }, member.id === newId ? 201 : 200);
});

partyRoutes.delete("/:partyId/members/:memberId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, c.req.param("partyId"));
	const memberId = c.req.param("memberId");
	if (!isValidUuid(memberId)) throw apiError(400, "The member id is invalid.");
	const target = await db.prepare("SELECT id, name, added_by_organiser FROM party_members WHERE id = ? AND party_id = ?")
		.bind(memberId, party.id).first<Pick<PartyMemberRow, "id" | "name"> & { added_by_organiser: number }>();
	if (!target) throw apiError(404, "That person is not part of this party.");

	const [admin, caller] = await Promise.all([isAdmin(c, party), getMember(c, party.id)]);
	if (!admin && caller?.id !== target.id) throw apiError(403, "Only the organiser can remove other people.");
	if (!admin && target.added_by_organiser === 1) {
		// Guests & RSVP (0006): leaving a row the organiser added (and this device claimed) only unlinks
		// this device, so the organiser's entry survives a mistaken or malicious claim.
		await db.prepare("UPDATE party_members SET browser_id = NULL WHERE id = ? AND party_id = ?").bind(target.id, party.id).run();
		return c.json({ ok: true });
	}

	try {
		await db.prepare("DELETE FROM party_members WHERE id = ? AND party_id = ?").bind(target.id, party.id).run();
	} catch (error) {
		// Feature tables (budget expenses/payments, Secret Santa draws) use NO ACTION foreign keys that block removal.
		if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
			throw apiError(409, `${target.name} can’t be removed yet: they’re still part of budget expenses or payments, or a drawn Secret Santa. Take them out of those expenses and payments (or reset the draw) first.`);
		}
		throw error;
	}
	return c.json({ ok: true });
});
