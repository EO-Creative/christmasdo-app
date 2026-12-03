/** Shared search snapshots, shortlist and category votes. Mounted at /api/searches. */
import { Hono, type Context } from "hono";
import type { VenueType } from "../../shared/search-intent.ts";
import type { AppEnv } from "../types.ts";
import { venueTypes, type NormalizedVenue } from "../lib/geoapify.ts";
import { isValidVenue, readSearch, snapshotHasVenue, validateSnapshot } from "../lib/search-snapshot.ts";
import { applyLiveProfiles } from "../lib/venues.ts";
import { stripProfileFields } from "../../shared/venue-profile.ts";
import { getSessionUser } from "../lib/auth.ts";
import { requireMember, resolveMember } from "../lib/party-auth.ts";
import { isRecord, isValidShareId, isValidUuid } from "../lib/validation.ts";

export const searchRoutes = new Hono<AppEnv>();

/**
 * Votes on a party's search count once per member, not once per browser: when the voter id (the
 * client's browser id) belongs to a member of the search's party — on any of their devices — the vote
 * is stored as `member:<memberId>`. Clients can't send that form (voter ids must be UUIDs), so nobody
 * can vote as someone else by member id. A signed-in caller with a membership in the search's party
 * (0013) votes as that member from any device. Standalone searches, and browsers outside the party,
 * keep per-browser voting unchanged.
 */
async function resolveVoterId(c: Context<AppEnv>, db: D1Database, searchId: string, voterId: string): Promise<string> {
	const partyId = await db.prepare("SELECT party_id FROM searches WHERE id = ?").bind(searchId).first<string | null>("party_id");
	if (!partyId) return voterId;
	const user = await getSessionUser(c);
	// Same rule as getMember: the account's membership, else the voter's browser (never a browser row
	// that belongs to a different signed-in account).
	const member = await resolveMember(db, partyId, user?.id, voterId.toLowerCase());
	return member ? `member:${member.id}` : voterId;
}

searchRoutes.post("/", async (c) => {
	if (!c.env.DB) return c.json({ error: "Shared searches are not configured. Set up the Cloudflare D1 database." }, 503);
	const contentLength = Number(c.req.header("content-length") || 0);
	if (contentLength > 1_000_000) return c.json({ error: "Search snapshot is too large." }, 413);
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ error: "Search snapshot must be valid JSON." }, 400);
	}
	const snapshot = validateSnapshot(body);
	if (!snapshot) return c.json({ error: "Search snapshot is invalid." }, 400);
	if (JSON.stringify(snapshot).length > 1_000_000) return c.json({ error: "Search snapshot is too large." }, 413);

	// Optional party link: the new search becomes the party's active (shared) shortlist.
	const partyId = isRecord(body) ? body.partyId : undefined;
	if (partyId !== undefined && partyId !== null) {
		if (!isValidUuid(partyId)) return c.json({ error: "This party link is invalid." }, 400);
		await requireMember(c, partyId);
	}

	const id = crypto.randomUUID();
	const now = Date.now();
	try {
		if (typeof partyId === "string") {
			await c.env.DB.batch([
				c.env.DB.prepare("INSERT INTO searches (id, created_at, search_json, party_id) VALUES (?, ?, ?, ?)")
					.bind(id, now, JSON.stringify(snapshot), partyId),
				c.env.DB.prepare("UPDATE parties SET active_search_id = ?, updated_at = ? WHERE id = ?")
					.bind(id, now, partyId),
			]);
		} else {
			await c.env.DB.prepare("INSERT INTO searches (id, created_at, search_json) VALUES (?, ?, ?)")
				.bind(id, now, JSON.stringify(snapshot))
				.run();
		}
		return c.json({ id }, 201);
	} catch {
		return c.json({ error: "Could not save this search. Please try again." }, 503);
	}
});

searchRoutes.get("/:id", async (c) => {
	if (!c.env.DB) return c.json({ error: "Shared searches are not configured. Set up the Cloudflare D1 database." }, 503);
	const id = c.req.param("id");
	if (!isValidShareId(id)) return c.json({ error: "This share link is invalid." }, 400);
	const voterId = c.req.query("voterId");
	if (voterId !== undefined && !isValidShareId(voterId)) return c.json({ error: "The voting identity is invalid." }, 400);

	try {
		const search = await readSearch(c.env.DB, id);
		if (!search) return c.json({ error: "This shared search could not be found." }, 404);
		const myVoterId = voterId === undefined ? undefined : await resolveVoterId(c, c.env.DB, id, voterId);
		const shortlistRows = await c.env.DB.prepare(`
			SELECT s.venue_id, s.added_at, v.category, v.voter_id
			FROM shortlist AS s
			LEFT JOIN category_votes AS v ON v.search_id = s.search_id AND v.venue_id = s.venue_id
			WHERE s.search_id = ?
			ORDER BY s.added_at ASC
		`).bind(id).all<{
			venue_id: string;
			added_at: number;
			category: string | null;
			voter_id: string | null;
		}>();
		const shortlistByVenue = new Map<string, {
			venueId: string;
			addedAt: number;
			votes: Record<VenueType, number>;
			votedByMe: VenueType[];
		}>();
		for (const row of shortlistRows.results) {
			let entry = shortlistByVenue.get(row.venue_id);
			if (!entry) {
				entry = {
					venueId: row.venue_id,
					addedAt: row.added_at,
					votes: { activities: 0, food: 0, drinks: 0 },
					votedByMe: [],
				};
				shortlistByVenue.set(row.venue_id, entry);
			}
			if (row.category && venueTypes.includes(row.category as VenueType)) {
				const category = row.category as VenueType;
				entry.votes[category]++;
				if (myVoterId !== undefined && row.voter_id === myVoterId && !entry.votedByMe.includes(category)) entry.votedByMe.push(category);
			}
		}
		const shortlist = [...shortlistByVenue.values()].sort((first, second) =>
			Object.values(second.votes).reduce((total, count) => total + count, 0) -
			Object.values(first.votes).reduce((total, count) => total + count, 0) || first.addedAt - second.addedAt,
		);
		c.header("Cache-Control", "no-store");
		return c.json({
			id,
			createdAt: search.createdAt,
			// Live venue business profiles, applied now (stored snapshots never carry them).
			snapshot: { ...search.snapshot, results: await applyLiveProfiles(c.env.DB, search.snapshot.results, search.snapshot.anchor ?? search.snapshot.location) },
			shortlist,
		});
	} catch {
		return c.json({ error: "Could not load this shared search. Please try again." }, 503);
	}
});

searchRoutes.post("/:id/shortlist", async (c) => {
	if (!c.env.DB) return c.json({ error: "Shared searches are not configured. Set up the Cloudflare D1 database." }, 503);
	const id = c.req.param("id");
	if (!isValidShareId(id)) return c.json({ error: "This share link is invalid." }, 400);
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ error: "Shortlist update must be valid JSON." }, 400);
	}
	if (!isRecord(body) || typeof body.venueId !== "string" || body.venueId.length < 1 || body.venueId.length > 200 ||
		(body.action !== "add" && body.action !== "remove")) return c.json({ error: "Shortlist update is invalid." }, 400);

	try {
		const search = await readSearch(c.env.DB, id);
		if (!search) return c.json({ error: "This shared search could not be found." }, 404);
		if (body.action === "add" && body.entries !== undefined) {
			if (!Array.isArray(body.entries) || body.entries.length > venueTypes.length || body.entries.length === 0 ||
				body.entries.some((entry) => !isRecord(entry) || !search.snapshot.types.includes(entry.type as VenueType) ||
					!isValidVenue(entry.venue) || entry.venue.id !== body.venueId || JSON.stringify(entry.venue).length > 5000)) {
				return c.json({ error: "The map venue is invalid." }, 400);
			}
			for (const entry of body.entries as { type: VenueType; venue: NormalizedVenue }[]) {
				entry.venue = stripProfileFields(entry.venue); // never store client-claimed profile data
				const path = `$.results.${entry.type}`;
				await c.env.DB.prepare(`
					UPDATE searches SET search_json = json_insert(search_json, ? || '[#]', json(?))
					WHERE id = ? AND json_array_length(search_json, ?) < 200
					AND length(search_json) + length(?) < 1000000
					AND NOT EXISTS (SELECT 1 FROM json_each(search_json, ?) WHERE json_extract(value, '$.id') = ?)
				`).bind(path, JSON.stringify(entry.venue), id, path, JSON.stringify(entry.venue), path, body.venueId).run();
			}
			const updated = await readSearch(c.env.DB, id);
			if (!updated || body.entries.some((entry) => !updated.snapshot.results[(entry as { type: VenueType }).type].some((venue) => venue.id === body.venueId))) {
				return c.json({ error: "This shared search has reached its venue limit." }, 409);
			}
		}
		if (!snapshotHasVenue(search.snapshot, body.venueId) && !(body.action === "add" && Array.isArray(body.entries))) return c.json({ error: "That venue is not part of this search." }, 404);
		if (body.action === "add") {
			await c.env.DB.prepare("INSERT OR IGNORE INTO shortlist (search_id, venue_id, added_at) VALUES (?, ?, ?)")
				.bind(id, body.venueId, Date.now()).run();
		} else {
			await c.env.DB.prepare("DELETE FROM shortlist WHERE search_id = ? AND venue_id = ?")
				.bind(id, body.venueId).run();
		}
		return c.json({ ok: true });
	} catch {
		return c.json({ error: "Could not update the shortlist. Please try again." }, 503);
	}
});

searchRoutes.post("/:id/votes", async (c) => {
	if (!c.env.DB) return c.json({ error: "Shared searches are not configured. Set up the Cloudflare D1 database." }, 503);
	const id = c.req.param("id");
	if (!isValidShareId(id)) return c.json({ error: "This share link is invalid." }, 400);
	let body: unknown;
	try {
		body = await c.req.json();
	} catch {
		return c.json({ error: "Vote update must be valid JSON." }, 400);
	}
	if (!isRecord(body) || typeof body.venueId !== "string" || body.venueId.length < 1 || body.venueId.length > 200 ||
		typeof body.category !== "string" || !venueTypes.includes(body.category as VenueType) ||
		typeof body.voterId !== "string" || !isValidShareId(body.voterId) || typeof body.voted !== "boolean") {
		return c.json({ error: "Vote update is invalid." }, 400);
	}

	try {
		const search = await readSearch(c.env.DB, id);
		if (!search) return c.json({ error: "This shared search could not be found." }, 404);
		if (!snapshotHasVenue(search.snapshot, body.venueId)) return c.json({ error: "That venue is not part of this search." }, 404);
		const category = body.category as VenueType;
		if (!search.snapshot.results[category].some((venue) => venue.id === body.venueId)) {
			return c.json({ error: "That venue is not part of this category." }, 400);
		}
		const shortlistEntry = await c.env.DB.prepare("SELECT venue_id FROM shortlist WHERE search_id = ? AND venue_id = ?")
			.bind(id, body.venueId).first();
		if (!shortlistEntry) return c.json({ error: "Add the venue to the shortlist before voting." }, 409);
		const voterId = await resolveVoterId(c, c.env.DB, id, body.voterId);
		if (body.voted) {
			await c.env.DB.prepare(`
				INSERT INTO category_votes (search_id, category, venue_id, voter_id, created_at)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT(search_id, category, voter_id) DO UPDATE SET
					venue_id = excluded.venue_id,
					created_at = excluded.created_at
			`).bind(id, category, body.venueId, voterId, Date.now()).run();
		} else {
			await c.env.DB.prepare("DELETE FROM category_votes WHERE search_id = ? AND category = ? AND venue_id = ? AND voter_id = ?")
				.bind(id, category, body.venueId, voterId).run();
		}
		return c.json({ ok: true });
	} catch {
		return c.json({ error: "Could not record your vote. Please try again." }, 503);
	}
});
