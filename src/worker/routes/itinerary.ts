/**
 * Run of the night: the party's timed itinerary and its calendar feed. Mounted at /api/parties/:partyId/itinerary.
 * Reads are public to anyone with the party link, consistent with the public calendar feed.
 *
 *   GET    /                 anyone with the link: items in order
 *   POST   /                 organiser: append an item (409 at the cap)
 *   PUT    /                 organiser: replace every item ("build from the vote")
 *   PUT    /order            organiser: { ids } — a full permutation of the current items
 *   PATCH  /:itemId          organiser: partial update
 *   DELETE /:itemId          organiser
 *   GET    /calendar.ics     anyone with the link: RFC 5545 calendar (inline; ?download=1 = attachment); 409 without a date
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { requireAdmin, requireParty } from "../lib/party-auth.ts";
import { toPartyDto } from "../lib/parties.ts";
import { hasControlCharacters, isLatitude, isLongitude, isRecord, isValidUuid, optionalText, requiredText } from "../lib/validation.ts";
import {
	ITINERARY_LIMITS, MAX_ITINERARY_ITEMS, isItineraryKind, isTime, type ItineraryItem, type ItineraryItemInput,
} from "../../shared/itinerary.ts";
import { buildPartyCalendar, publicOrigin } from "../../shared/ics.ts";

export const itineraryRoutes = new Hono<AppEnv>();

interface ItineraryRow {
	id: string;
	party_id: string;
	position: number;
	start_time: string;
	end_time: string | null;
	title: string;
	notes: string | null;
	venue_name: string | null;
	venue_address: string | null;
	lat: number | null;
	lon: number | null;
	venue_id: string | null;
	kind: ItineraryItem["kind"];
	created_at: number;
}

const ITEM_COLUMNS = "id, party_id, position, start_time, end_time, title, notes, venue_name, venue_address, lat, lon, venue_id, kind, created_at";
const INPUT_FIELDS = ["startTime", "endTime", "title", "notes", "venueName", "venueAddress", "lat", "lon", "venueId", "kind"] as const;

function toItemDto(row: ItineraryRow): ItineraryItem {
	return {
		id: row.id,
		position: row.position,
		startTime: row.start_time,
		endTime: row.end_time,
		title: row.title,
		notes: row.notes,
		venueName: row.venue_name,
		venueAddress: row.venue_address,
		lat: row.lat,
		lon: row.lon,
		venueId: row.venue_id,
		kind: row.kind,
		createdAt: row.created_at,
	};
}

async function listItems(db: D1Database, partyId: string): Promise<ItineraryItem[]> {
	const { results } = await db.prepare(
		`SELECT ${ITEM_COLUMNS} FROM itinerary_items WHERE party_id = ? ORDER BY position ASC, created_at ASC LIMIT ?`,
	).bind(partyId, MAX_ITINERARY_ITEMS).all<ItineraryRow>();
	return results.map(toItemDto);
}

/** Field parsers; each throws a 400 `{ error }` for invalid input. */
const parsers: { [Key in keyof ItineraryItemInput]: (value: unknown) => ItineraryItemInput[Key] } = {
	startTime: (value) => {
		if (!isTime(value)) throw apiError(400, "Choose a valid start time (HH:MM, 24-hour).");
		return value;
	},
	endTime: (value) => {
		if (value === undefined || value === null || value === "") return null;
		if (!isTime(value)) throw apiError(400, "Choose a valid end time (HH:MM, 24-hour), or leave it open-ended.");
		return value;
	},
	title: (value) => requiredText(value, "Title", { max: ITINERARY_LIMITS.title }),
	notes: (value) => optionalText(value, "Notes", { max: ITINERARY_LIMITS.notes, multiline: true }),
	venueName: (value) => optionalText(value, "Venue name", { max: ITINERARY_LIMITS.venueName }),
	venueAddress: (value) => optionalText(value, "Venue address", { max: ITINERARY_LIMITS.venueAddress }),
	lat: (value) => {
		if (value === undefined || value === null) return null;
		if (!isLatitude(value)) throw apiError(400, "The venue has an invalid latitude.");
		return value;
	},
	lon: (value) => {
		if (value === undefined || value === null) return null;
		if (!isLongitude(value)) throw apiError(400, "The venue has an invalid longitude.");
		return value;
	},
	venueId: (value) => {
		if (value === undefined || value === null || value === "") return null;
		if (typeof value !== "string" || value.length > ITINERARY_LIMITS.venueId || hasControlCharacters(value)) {
			throw apiError(400, "The venue reference is invalid.");
		}
		return value;
	},
	kind: (value) => {
		if (value === undefined || value === null) return "other";
		if (!isItineraryKind(value)) throw apiError(400, "Kind must be one of meet, activity, food, drinks, travel or other.");
		return value;
	},
};

function assertCoherent(item: ItineraryItemInput): void {
	if (item.endTime !== null && item.endTime === item.startTime) {
		throw apiError(400, "The end time must be different from the start time.");
	}
	if ((item.lat === null) !== (item.lon === null)) {
		throw apiError(400, "Provide both latitude and longitude for the venue, or neither.");
	}
}

/** Parses a full item body (missing optional fields become null). */
function parseItem(body: Record<string, unknown>): ItineraryItemInput {
	rejectUnknownKeys(body, INPUT_FIELDS);
	const item = Object.fromEntries(INPUT_FIELDS.map((field) => [field, parsers[field](body[field])])) as unknown as ItineraryItemInput;
	assertCoherent(item);
	return item;
}

function itemValues(item: ItineraryItemInput): (string | number | null)[] {
	return [item.startTime, item.endTime, item.title, item.notes, item.venueName, item.venueAddress, item.lat, item.lon, item.venueId, item.kind];
}

function requireItemId(c: Context<AppEnv>): string {
	const itemId = c.req.param("itemId");
	if (!isValidUuid(itemId)) throw apiError(400, "This itinerary item link is invalid.");
	return itemId;
}

itineraryRoutes.get("/", async (c) => {
	const party = await requireParty(c, c.req.param("partyId")!);
	const items = await listItems(requireDb(c), party.id);
	noStore(c);
	return c.json({ items, limit: MAX_ITINERARY_ITEMS });
});

itineraryRoutes.post("/", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const item = parseItem(await readJsonObject(c, { invalidMessage: "Itinerary item must be valid JSON." }));
	const db = requireDb(c);
	const id = crypto.randomUUID();
	const now = Date.now();
	// Count check and position are computed in the same statement, so concurrent adds cannot pass the cap.
	const result = await db.prepare(`
		INSERT INTO itinerary_items (id, party_id, position, start_time, end_time, title, notes, venue_name, venue_address, lat, lon, venue_id, kind, created_at)
		SELECT ?, ?, COALESCE((SELECT MAX(position) + 1 FROM itinerary_items WHERE party_id = ?), 0), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM itinerary_items WHERE party_id = ?) < ?
	`).bind(id, party.id, party.id, ...itemValues(item), now, party.id, MAX_ITINERARY_ITEMS).run();
	if (!result.meta.changes) throw apiError(409, `The plan can have at most ${MAX_ITINERARY_ITEMS} items. Remove one first.`);
	const row = await db.prepare(`SELECT ${ITEM_COLUMNS} FROM itinerary_items WHERE id = ?`).bind(id).first<ItineraryRow>();
	return c.json({ item: toItemDto(row!) }, 201);
});

itineraryRoutes.put("/", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { maxBytes: 65_536, invalidMessage: "The plan must be valid JSON." });
	rejectUnknownKeys(body, ["items"]);
	if (!Array.isArray(body.items)) throw apiError(400, "Send the plan as an items list.");
	if (body.items.length > MAX_ITINERARY_ITEMS) throw apiError(409, `The plan can have at most ${MAX_ITINERARY_ITEMS} items.`);
	const items = body.items.map((entry, index) => {
		if (!isRecord(entry)) throw apiError(400, `Item ${index + 1} is invalid.`);
		return parseItem(entry);
	});
	const db = requireDb(c);
	const now = Date.now();
	await db.batch([
		db.prepare("DELETE FROM itinerary_items WHERE party_id = ?").bind(party.id),
		...items.map((item, position) => db.prepare(`
			INSERT INTO itinerary_items (id, party_id, position, start_time, end_time, title, notes, venue_name, venue_address, lat, lon, venue_id, kind, created_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		`).bind(crypto.randomUUID(), party.id, position, ...itemValues(item), now)),
	]);
	return c.json({ items: await listItems(db, party.id) });
});

itineraryRoutes.put("/order", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const body = await readJsonObject(c, { invalidMessage: "The new order must be valid JSON." });
	rejectUnknownKeys(body, ["ids"]);
	const ids = body.ids;
	if (!Array.isArray(ids) || ids.length > MAX_ITINERARY_ITEMS || !ids.every(isValidUuid) || new Set(ids).size !== ids.length) {
		throw apiError(400, "Send the new order as a list of item ids.");
	}
	const db = requireDb(c);
	const current = await listItems(db, party.id);
	const currentIds = new Set(current.map((item) => item.id));
	if (ids.length !== current.length || !ids.every((id) => currentIds.has(id))) {
		throw apiError(409, "The plan changed while you were reordering. Refresh and try again.");
	}
	if (ids.length) {
		await db.batch(ids.map((id, position) =>
			db.prepare("UPDATE itinerary_items SET position = ? WHERE id = ? AND party_id = ?").bind(position, id, party.id)));
	}
	return c.json({ items: await listItems(db, party.id) });
});

itineraryRoutes.patch("/:itemId", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const itemId = requireItemId(c);
	const body = await readJsonObject(c, { invalidMessage: "Itinerary item must be valid JSON." });
	rejectUnknownKeys(body, INPUT_FIELDS);
	const db = requireDb(c);
	const row = await db.prepare(`SELECT ${ITEM_COLUMNS} FROM itinerary_items WHERE id = ? AND party_id = ?`)
		.bind(itemId, party.id).first<ItineraryRow>();
	if (!row) throw apiError(404, "That itinerary item could not be found.");
	const merged: ItineraryItemInput = { ...toItemDto(row) };
	for (const field of INPUT_FIELDS) {
		if (field in body) (merged as unknown as Record<string, unknown>)[field] = parsers[field](body[field]);
	}
	assertCoherent(merged);
	await db.prepare(`
		UPDATE itinerary_items SET start_time = ?, end_time = ?, title = ?, notes = ?, venue_name = ?, venue_address = ?,
			lat = ?, lon = ?, venue_id = ?, kind = ? WHERE id = ? AND party_id = ?
	`).bind(...itemValues(merged), itemId, party.id).run();
	const updated = await db.prepare(`SELECT ${ITEM_COLUMNS} FROM itinerary_items WHERE id = ?`).bind(itemId).first<ItineraryRow>();
	return c.json({ item: toItemDto(updated!) });
});

itineraryRoutes.delete("/:itemId", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const itemId = requireItemId(c);
	const result = await requireDb(c).prepare("DELETE FROM itinerary_items WHERE id = ? AND party_id = ?").bind(itemId, party.id).run();
	if (!result.meta.changes) throw apiError(404, "That itinerary item could not be found.");
	return c.json({ ok: true });
});

itineraryRoutes.get("/calendar.ics", async (c) => {
	const party = toPartyDto(await requireParty(c, c.req.param("partyId")!));
	if (!party.eventDate) {
		throw apiError(409, "This party has no date yet, so there is nothing to add to a calendar. Ask the organiser to set the date.");
	}
	const items = await listItems(requireDb(c), party.id);
	const partyUrl = `${publicOrigin(c.req.url)}/p/${party.id}`;
	const ics = buildPartyCalendar({ party: { ...party, eventDate: party.eventDate }, items, partyUrl, now: new Date() });
	const filename = `${party.name.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").toLowerCase().slice(0, 60) || "christmas-do"}.ics`;
	noStore(c);
	return c.body(ics, 200, {
		"Content-Type": "text/calendar; charset=utf-8",
		// Inline by default so calendar subscriptions (webcal:) render; ?download=1 forces a file download.
		"Content-Disposition": `${c.req.query("download") === "1" ? "attachment" : "inline"}; filename="${filename}"`,
	});
});
