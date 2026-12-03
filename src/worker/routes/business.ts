/**
 * Venue business accounts: claim a map venue, create a new one, edit its profile. Mounted at
 * /api/business. Every route needs a signed-in account (magic link, routes/auth.ts).
 *
 *   GET   /me                     the caller's venues and claims (+ isSiteAdmin, for the admin link)
 *   POST  /claims                 { sourceKey, placeId, note? } claim a map venue (auto-approved by email domain)
 *   POST  /venues                 create a venue that isn't in map data (pending admin review)
 *   GET   /venues/:venueId        manager only
 *   PATCH /venues/:venueId        manager only; profile fields (lib/venues.ts PROFILE_KEYS)
 *   POST  /venues/:venueId/submit resubmit a rejected created venue for review
 *
 * Claimant and manager emails are never returned here (site admins see claimant emails in routes/admin.ts).
 */
import { Hono } from "hono";
import { emailMatchesWebsite } from "../../shared/venue-domain.ts";
import { isGeoapifyPlaceId, isVenueSourceKey } from "../../shared/venue-key.ts";
import {
	isVenueCategory, VENUE_ADDRESS_MAX, VENUE_CLAIM_NOTE_MAX, VENUE_NAME_MAX, type VenueClaimDto,
} from "../../shared/venue-profile.ts";
import type { AppEnv } from "../types.ts";
import { requireUser } from "../lib/auth.ts";
import { geoapifyKey } from "../lib/geoapify.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { isSiteAdmin } from "../lib/site-roles.ts";
import { isLatitude, isLongitude, optionalText, requiredText } from "../lib/validation.ts";
import { fetchPlaceDetails, guessVenueCategory, type PlaceDetails } from "../lib/venue-places.ts";
import {
	bumpVenueRequestLimit, findVenue, MAX_PENDING_CLAIMS_PER_USER, MAX_VENUES_PER_USER, normalisePhone, normaliseWebsite,
	parseVenueType, PROFILE_KEYS, profileUpdate, requireVenueManager, toManagedVenueDto, VENUE_COLUMNS, type VenueRow,
} from "../lib/venues.ts";

export const businessRoutes = new Hono<AppEnv>();

interface ClaimRow {
	id: string;
	venue_id: string;
	venue_name: string;
	method: VenueClaimDto["method"];
	status: VenueClaimDto["status"];
	created_at: number;
	decided_at: number | null;
}

const toClaimDto = (row: ClaimRow): VenueClaimDto => ({
	id: row.id,
	venueId: row.venue_id,
	venueName: row.venue_name,
	method: row.method,
	status: row.status,
	createdAt: row.created_at,
	decidedAt: row.decided_at,
});

async function readClaim(db: D1Database, claimId: string): Promise<VenueClaimDto> {
	const row = await db.prepare(`
		SELECT c.id, c.venue_id, v.name AS venue_name, c.method, c.status, c.created_at, c.decided_at
		FROM venue_claims c JOIN venues v ON v.id = c.venue_id WHERE c.id = ?
	`).bind(claimId).first<ClaimRow>();
	if (!row) throw apiError(500, "Something went wrong. Please try again.");
	return toClaimDto(row);
}

async function ownedVenueCount(db: D1Database, userId: string): Promise<number> {
	return (await db.prepare("SELECT COUNT(*) AS n FROM venue_managers WHERE user_id = ?").bind(userId).first<number>("n")) ?? 0;
}

businessRoutes.get("/me", async (c) => {
	const user = await requireUser(c);
	const db = requireDb(c);
	const now = Date.now();
	const [venues, claims] = await Promise.all([
		db.prepare(`SELECT ${VENUE_COLUMNS}, m.role FROM venue_managers m JOIN venues v ON v.id = m.venue_id
			WHERE m.user_id = ? ORDER BY v.name COLLATE NOCASE, v.id LIMIT 100`).bind(user.id).all<VenueRow & { role: "owner" | "manager" }>(),
		db.prepare(`SELECT c.id, c.venue_id, v.name AS venue_name, c.method, c.status, c.created_at, c.decided_at
			FROM venue_claims c JOIN venues v ON v.id = c.venue_id WHERE c.user_id = ? ORDER BY c.created_at DESC LIMIT 50`)
			.bind(user.id).all<ClaimRow>(),
	]);
	noStore(c);
	return c.json({
		venues: venues.results.map((row) => toManagedVenueDto(row, row.role, now)),
		claims: claims.results.map(toClaimDto),
		isSiteAdmin: await isSiteAdmin(c),
	});
});

businessRoutes.post("/claims", async (c) => {
	const user = await requireUser(c, "Sign in with your work email to claim a venue.");
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 4096 });
	rejectUnknownKeys(body, ["sourceKey", "placeId", "note"]);
	if (!isVenueSourceKey(body.sourceKey)) throw apiError(400, "This venue link is invalid. Open it again from the search results.");
	if (!isGeoapifyPlaceId(body.placeId)) throw apiError(400, "This venue link is invalid. Open it again from the search results.");
	const sourceKey = body.sourceKey;
	const placeId = body.placeId;
	const note = optionalText(body.note, "Note", { max: VENUE_CLAIM_NOTE_MAX, multiline: true });

	let venue = await db.prepare(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE v.source_key = ?`).bind(sourceKey).first<VenueRow>();
	if (venue) {
		const mine = await db.prepare("SELECT 1 AS ok FROM venue_managers WHERE venue_id = ? AND user_id = ?").bind(venue.id, user.id).first();
		if (mine) throw apiError(409, "You already manage this venue.");
		const pending = await db.prepare("SELECT 1 AS ok FROM venue_claims WHERE venue_id = ? AND user_id = ? AND status = 'pending'")
			.bind(venue.id, user.id).first();
		if (pending) throw apiError(409, "You've already asked to manage this venue. A site admin will review it soon.");
	}
	const pendingCount = await db.prepare("SELECT COUNT(*) AS n FROM venue_claims WHERE user_id = ? AND status = 'pending'")
		.bind(user.id).first<number>("n");
	if ((pendingCount ?? 0) >= MAX_PENDING_CLAIMS_PER_USER) {
		throw apiError(409, `You have ${MAX_PENDING_CLAIMS_PER_USER} claims waiting for review. Please wait for those first.`);
	}
	if ((await ownedVenueCount(db, user.id)) >= MAX_VENUES_PER_USER) {
		throw apiError(409, `One account can manage up to ${MAX_VENUES_PER_USER} venues. Contact us to manage more.`);
	}
	await bumpVenueRequestLimit(db, user.id);

	// Trusted map data: re-read the place; never use the client's copy of the search result.
	let details: PlaceDetails | undefined;
	const apiKey = geoapifyKey(c.env);
	try {
		details = apiKey ? await fetchPlaceDetails(apiKey, placeId) : undefined;
	} catch {
		details = undefined;
		if (!venue) throw apiError(502, "We couldn't look this venue up just now. Please try again shortly.");
	}
	if (!details && !venue) {
		if (!apiKey) throw apiError(503, "Venue search is not configured. Add GEOAPIFY_API_KEY to the Worker settings.");
		throw apiError(404, "We couldn't find that venue in the map data. Add it as a new venue instead.");
	}
	if (details && details.sourceKey !== sourceKey) throw apiError(400, "This venue link doesn't match the map data. Open it again from the search results.");

	const now = Date.now();
	if (!venue && details) {
		const guess = guessVenueCategory(details.categories);
		await db.prepare(`INSERT INTO venues (id, source_key, geoapify_place_id, name, lat, lon, address, website, phone, venue_type, category,
			status, created_by_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', NULL, ?, ?)
			ON CONFLICT (source_key) DO NOTHING`)
			.bind(crypto.randomUUID(), sourceKey, details.placeId, details.name.slice(0, VENUE_NAME_MAX), details.lat, details.lon,
				details.address?.slice(0, VENUE_ADDRESS_MAX) ?? null, safeWebsite(details.website), safePhone(details.phone),
				guess.venueType, guess.category, now, now)
			.run();
		venue = await db.prepare(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE v.source_key = ?`).bind(sourceKey).first<VenueRow>();
	}
	if (!venue) throw apiError(500, "Something went wrong. Please try again.");

	const hasOwner = await db.prepare("SELECT 1 AS ok FROM venue_managers WHERE venue_id = ? AND role = 'owner'").bind(venue.id).first();
	// Automatic approval only against the website freshly read from map data, never one edited here.
	const automatic = !hasOwner && details !== undefined && emailMatchesWebsite(user.email, details.website);
	const claimId = crypto.randomUUID();
	if (automatic) {
		try {
			await db.batch([
				db.prepare(`INSERT INTO venue_claims (id, venue_id, user_id, method, status, note, created_at, decided_at)
					VALUES (?, ?, ?, 'email_domain', 'approved', ?, ?, ?)`).bind(claimId, venue.id, user.id, note, now, now),
				db.prepare("INSERT INTO venue_managers (venue_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(venue.id, user.id, now),
				db.prepare("UPDATE venues SET status = 'published', updated_at = ? WHERE id = ? AND status = 'draft'").bind(now, venue.id),
			]);
		} catch {
			// Someone became the owner a moment ago (one owner per venue): fall back to review.
			return createPendingClaim();
		}
		const updated = await findVenue(db, venue.id);
		noStore(c);
		return c.json({ claim: await readClaim(db, claimId), venue: updated ? toManagedVenueDto(updated, "owner") : null }, 201);
	}
	return createPendingClaim();

	async function createPendingClaim() {
		try {
			await db.prepare(`INSERT INTO venue_claims (id, venue_id, user_id, method, status, note, created_at)
				VALUES (?, ?, ?, 'manual', 'pending', ?, ?)`).bind(claimId, venue!.id, user.id, note, now).run();
		} catch {
			throw apiError(409, "You've already asked to manage this venue. A site admin will review it soon.");
		}
		noStore(c);
		return c.json({ claim: await readClaim(db, claimId), venue: null }, 201);
	}
});

/** Map data is untrusted text: keep it only when it passes the same checks as a manager's edit. */
function safeWebsite(value: string | null): string | null {
	try {
		return normaliseWebsite(value);
	} catch {
		return null;
	}
}

function safePhone(value: string | null): string | null {
	try {
		return normalisePhone(value);
	} catch {
		return null;
	}
}

businessRoutes.post("/venues", async (c) => {
	const user = await requireUser(c, "Sign in with your work email to add a venue.");
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 8192 });
	rejectUnknownKeys(body, ["name", "lat", "lon", "address", "website", "phone", "venueType", "category", "description",
		"capacitySeated", "capacityStanding", "pricePerHeadMinPence", "pricePerHeadMaxPence", "privateHire"]);
	const name = requiredText(body.name, "Venue name", { max: VENUE_NAME_MAX });
	if (!isLatitude(body.lat) || !isLongitude(body.lon)) throw apiError(400, "Choose the venue's location from the suggestions.");
	const venueType = parseVenueType(body.venueType);
	if (!isVenueCategory(venueType, body.category)) throw apiError(400, "Choose a category that matches the venue type.");
	const address = requiredText(body.address, "Address", { max: VENUE_ADDRESS_MAX });
	if ((await ownedVenueCount(db, user.id)) >= MAX_VENUES_PER_USER) {
		throw apiError(409, `One account can manage up to ${MAX_VENUES_PER_USER} venues. Contact us to manage more.`);
	}
	const now = Date.now();
	const base: VenueRow = {
		id: crypto.randomUUID(), source_key: null, geoapify_place_id: null, name, lat: body.lat, lon: body.lon, address,
		website: null, phone: null, venue_type: venueType, category: body.category, description: null, capacity_seated: null,
		capacity_standing: null, price_per_head_min_pence: null, price_per_head_max_pence: null, private_hire: 0,
		status: "pending_review", listing_status: "inactive", listing_active_until: null, created_by_user_id: user.id,
		created_at: now, updated_at: now,
	};
	const profile = profileUpdate(body, base);
	await bumpVenueRequestLimit(db, user.id);
	await db.batch([
		db.prepare(`INSERT INTO venues (id, name, lat, lon, address, website, phone, venue_type, category, description, capacity_seated,
			capacity_standing, price_per_head_min_pence, price_per_head_max_pence, private_hire, status, created_by_user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?)`)
			.bind(base.id, profile.name, base.lat, base.lon, profile.address, profile.website, profile.phone, profile.venue_type, profile.category,
				profile.description, profile.capacity_seated, profile.capacity_standing, profile.price_per_head_min_pence,
				profile.price_per_head_max_pence, profile.private_hire, user.id, now, now),
		db.prepare("INSERT INTO venue_managers (venue_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").bind(base.id, user.id, now),
	]);
	const created = await findVenue(db, base.id);
	noStore(c);
	return c.json({ venue: toManagedVenueDto(created!, "owner") }, 201);
});

businessRoutes.get("/venues/:venueId", async (c) => {
	const { venue, role } = await requireVenueManager(c, c.req.param("venueId"));
	noStore(c);
	return c.json({ venue: toManagedVenueDto(venue, role) });
});

businessRoutes.patch("/venues/:venueId", async (c) => {
	const { venue, role } = await requireVenueManager(c, c.req.param("venueId"));
	const body = await readJsonObject(c, { maxBytes: 8192 });
	rejectUnknownKeys(body, PROFILE_KEYS);
	const next = profileUpdate(body, venue);
	const db = requireDb(c);
	const now = Date.now();
	await db.prepare(`UPDATE venues SET name = ?, address = ?, website = ?, phone = ?, venue_type = ?, category = ?, description = ?,
		capacity_seated = ?, capacity_standing = ?, price_per_head_min_pence = ?, price_per_head_max_pence = ?, private_hire = ?, updated_at = ?
		WHERE id = ?`)
		.bind(next.name, next.address, next.website, next.phone, next.venue_type, next.category, next.description, next.capacity_seated,
			next.capacity_standing, next.price_per_head_min_pence, next.price_per_head_max_pence, next.private_hire, now, venue.id)
		.run();
	const updated = await findVenue(db, venue.id);
	noStore(c);
	return c.json({ venue: toManagedVenueDto(updated!, role) });
});

businessRoutes.post("/venues/:venueId/submit", async (c) => {
	const { venue, role } = await requireVenueManager(c, c.req.param("venueId"));
	if (venue.status !== "rejected") throw apiError(409, "Only a venue that wasn't approved can be sent for review again.");
	const db = requireDb(c);
	await db.prepare("UPDATE venues SET status = 'pending_review', updated_at = ? WHERE id = ? AND status = 'rejected'").bind(Date.now(), venue.id).run();
	const updated = await findVenue(db, venue.id);
	noStore(c);
	return c.json({ venue: toManagedVenueDto(updated!, role) });
});
