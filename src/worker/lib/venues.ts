/**
 * Venue business profiles (migrations/0014_venue_profiles.sql): row types, the ONE definition of a
 * "live" listing, manager authorisation, profile validation, and merging live profiles into venue
 * search results.
 *
 * Billing plugs in by writing `venues.listing_status` ('inactive' | 'active' | 'comped') and
 * `venues.listing_active_until` (ms) only — every reader goes through liveVenueSql()/isVenueLive().
 */
import type { Context } from "hono";
import { isVenueSourceKey } from "../../shared/venue-key.ts";
import {
	isVenueCategory, profileCapacity, venueCategoryLabel, VENUE_ADDRESS_MAX, VENUE_CAPACITY_MAX,
	VENUE_DESCRIPTION_MAX, VENUE_NAME_MAX, VENUE_PHONE_MAX, VENUE_PRICE_MAX_PENCE, VENUE_WEBSITE_MAX,
	type ListingStatus, type ManagedVenueDto, type VenueProfileAugment, type VenueReviewReason, type VenueStatus,
} from "../../shared/venue-profile.ts";
import { websiteRegistrableDomain } from "../../shared/venue-domain.ts";
import type { SearchIntent, VenueType } from "../../shared/search-intent.ts";
import type { AppEnv } from "../types.ts";
import type { CachedVenue } from "../venue-cache.ts";
import { requireUser, type SessionUser } from "./auth.ts";
import { categoriesByType as defaultCategoriesByType, distanceBetween, requestedCategories, venueTypes } from "./geoapify.ts";
import { apiError, requireDb } from "./http.ts";
import { hashToken } from "./party-auth.ts";
import { isValidUuid, optionalText, requiredText } from "./validation.ts";

export interface VenueRow {
	id: string;
	source_key: string | null;
	geoapify_place_id: string | null;
	name: string;
	lat: number;
	lon: number;
	address: string | null;
	website: string | null;
	website_domain: string | null;
	phone: string | null;
	venue_type: VenueType;
	category: string;
	description: string | null;
	capacity_seated: number | null;
	capacity_standing: number | null;
	price_per_head_min_pence: number | null;
	price_per_head_max_pence: number | null;
	private_hire: number;
	status: VenueStatus;
	review_reason: VenueReviewReason | null;
	reviewed_at: number | null;
	changed_since_review: number;
	listing_status: ListingStatus;
	listing_active_until: number | null;
	created_by_user_id: string | null;
	created_at: number;
	updated_at: number;
}

/** Every column of `venues`, for `SELECT ${VENUE_COLUMNS} FROM venues v`. */
export const VENUE_COLUMNS = [
	"id", "source_key", "geoapify_place_id", "name", "lat", "lon", "address", "website", "website_domain", "phone", "venue_type", "category",
	"description", "capacity_seated", "capacity_standing", "price_per_head_min_pence", "price_per_head_max_pence",
	"private_hire", "status", "review_reason", "reviewed_at", "changed_since_review", "listing_status", "listing_active_until", "created_by_user_id", "created_at", "updated_at",
].map((column) => `v.${column}`).join(", ");

/* ----- Listing entitlement: the ONE place that decides whether a profile is public ----- */

/**
 * SQL condition: the venue's profile is public. `alias` is the venues table alias. Uses the database
 * clock, so it needs no bind parameters. Keep in step with {@link isVenueLive}.
 */
export function liveVenueSql(alias = "v"): string {
	return `(${alias}.status = 'published' AND (${alias}.listing_status = 'comped' OR ` +
		`(${alias}.listing_status = 'active' AND ${alias}.listing_active_until > CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))))`;
}

/** True when the venue's profile is public (published, and the listing is paid up or comped). */
export function isVenueLive(
	row: Pick<VenueRow, "status" | "listing_status" | "listing_active_until">,
	now = Date.now(),
): boolean {
	if (row.status !== "published") return false;
	if (row.listing_status === "comped") return true;
	return row.listing_status === "active" && typeof row.listing_active_until === "number" && row.listing_active_until > now;
}

/* ----- DTOs ----- */

export function toManagedVenueDto(row: VenueRow, role: "owner" | "manager" | null, now = Date.now()): ManagedVenueDto {
	return {
		id: row.id,
		sourceKey: row.source_key,
		name: row.name,
		lat: row.lat,
		lon: row.lon,
		address: row.address,
		website: row.website,
		phone: row.phone,
		venueType: row.venue_type,
		category: row.category,
		description: row.description,
		capacitySeated: row.capacity_seated,
		capacityStanding: row.capacity_standing,
		pricePerHeadMinPence: row.price_per_head_min_pence,
		pricePerHeadMaxPence: row.price_per_head_max_pence,
		privateHire: row.private_hire === 1,
		status: row.status,
		listing: { status: row.listing_status, activeUntil: row.listing_active_until, live: isVenueLive(row, now) },
		review: { reason: row.review_reason, reviewedAt: row.reviewed_at, changedSinceReview: row.changed_since_review === 1 },
		role,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

/* ----- Authorisation ----- */

export async function findVenue(db: D1Database, venueId: string): Promise<VenueRow | null> {
	return db.prepare(`SELECT ${VENUE_COLUMNS} FROM venues v WHERE v.id = ?`).bind(venueId).first<VenueRow>();
}

/** The caller's role for the venue, or null. */
export async function venueRole(db: D1Database, venueId: string, userId: string): Promise<"owner" | "manager" | null> {
	const role = await db.prepare("SELECT role FROM venue_managers WHERE venue_id = ? AND user_id = ?").bind(venueId, userId)
		.first<"owner" | "manager">("role");
	return role ?? null;
}

/**
 * The venue and the signed-in caller's role. 401 signed out, 400 malformed id, 404 unknown venue,
 * 403 when the caller doesn't manage it.
 */
export async function requireVenueManager(c: Context<AppEnv>, venueId: string | undefined): Promise<{ venue: VenueRow; role: "owner" | "manager"; user: SessionUser }> {
	const user = await requireUser(c);
	if (!isValidUuid(venueId)) throw apiError(400, "This venue link is invalid.");
	const db = requireDb(c);
	const venue = await findVenue(db, venueId.toLowerCase());
	if (!venue) throw apiError(404, "That venue doesn't exist.");
	const role = await venueRole(db, venue.id, user.id);
	if (!role) throw apiError(403, "Only the venue's managers can do that.");
	return { venue, role, user };
}

/* ----- Rate limits (shared auth_rate_limits table; keys never contain personal data) ----- */

export const MAX_VENUE_REQUESTS_PER_DAY = 10;
export const MAX_PENDING_CLAIMS_PER_USER = 5;
export const MAX_VENUES_PER_USER = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

export const MAX_PLACE_LOOKUPS_PER_DAY = 50;

/**
 * Counts one claim/create request (or, with kind "lookup", one claim-page place lookup) for the user
 * today; throws 429 above the limit.
 */
export async function bumpVenueRequestLimit(db: D1Database, userId: string, kind: "request" | "lookup" = "request"): Promise<void> {
	const day = Math.floor(Date.now() / DAY_MS) * DAY_MS;
	const count = await db.prepare(`
		INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, 1)
		ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
		RETURNING count
	`).bind(`${kind === "lookup" ? "venue-lookup" : "venue-req"}:${await hashToken(userId)}`, day).first<number>("count");
	if ((count ?? 1) > (kind === "lookup" ? MAX_PLACE_LOOKUPS_PER_DAY : MAX_VENUE_REQUESTS_PER_DAY)) {
		throw apiError(429, "That's a lot of venue requests for one day. Please try again tomorrow.");
	}
}

/* ----- Profile validation ----- */

function optionalInteger(value: unknown, label: string, min: number, max: number): number | null {
	if (value === null || value === undefined || value === "") return null;
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
		throw apiError(400, `${label} must be a whole number between ${min.toLocaleString("en-GB")} and ${max.toLocaleString("en-GB")}.`);
	}
	return value;
}

/** A website as typed ("kingsarms.co.uk", "https://…") → a normalised https?:// URL, or null. */
export function normaliseWebsite(value: unknown): string | null {
	const text = optionalText(value, "Website", { max: VENUE_WEBSITE_MAX });
	if (text === null) return null;
	let url: URL;
	try {
		url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
	} catch {
		throw apiError(400, "Enter the website as a web address, like https://yourvenue.co.uk.");
	}
	if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password ||
		!/^(?!-)[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname)) {
		throw apiError(400, "Enter the website as a web address, like https://yourvenue.co.uk.");
	}
	const normalised = url.toString();
	if (normalised.length > VENUE_WEBSITE_MAX) throw apiError(400, `Website must be ${VENUE_WEBSITE_MAX} characters or fewer.`);
	return normalised;
}

export function normalisePhone(value: unknown): string | null {
	const text = optionalText(value, "Phone", { max: VENUE_PHONE_MAX });
	if (text === null) return null;
	if (!/^\+?[\d ()-]{5,40}$/.test(text) || (text.match(/\d/g)?.length ?? 0) < 5) {
		throw apiError(400, "Enter a phone number using digits, spaces, brackets, + or -.");
	}
	return text;
}

export function parseVenueType(value: unknown): VenueType {
	if (typeof value !== "string" || !venueTypes.includes(value as VenueType)) throw apiError(400, "Choose activities, food or drinks.");
	return value as VenueType;
}

/** Keys a manager may change with PATCH. */
export const PROFILE_KEYS = [
	"name", "address", "website", "phone", "venueType", "category", "description", "capacitySeated", "capacityStanding",
	"pricePerHeadMinPence", "pricePerHeadMaxPence", "privateHire",
] as const;

/**
 * Validates a partial profile update against the current row and returns the column values to write
 * (every editable column, merged). Throws 400 `{ error }` for any invalid field.
 */
export function profileUpdate(body: Record<string, unknown>, current: VenueRow) {
	const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key);
	const venueType = has("venueType") ? parseVenueType(body.venueType) : current.venue_type;
	const category = has("category") ? body.category : current.category;
	if (!isVenueCategory(venueType, category)) throw apiError(400, "Choose a category that matches the venue type.");
	const next = {
		name: has("name") ? requiredText(body.name, "Venue name", { max: VENUE_NAME_MAX }) : current.name,
		address: has("address") ? optionalText(body.address, "Address", { max: VENUE_ADDRESS_MAX }) : current.address,
		website: has("website") ? normaliseWebsite(body.website) : current.website,
		website_domain: current.website_domain,
		phone: has("phone") ? normalisePhone(body.phone) : current.phone,
		venue_type: venueType,
		category,
		description: has("description")
			? optionalText(body.description, "Description", { max: VENUE_DESCRIPTION_MAX, multiline: true })
			: current.description,
		capacity_seated: has("capacitySeated") ? optionalInteger(body.capacitySeated, "Seated capacity", 1, VENUE_CAPACITY_MAX) : current.capacity_seated,
		capacity_standing: has("capacityStanding") ? optionalInteger(body.capacityStanding, "Standing capacity", 1, VENUE_CAPACITY_MAX) : current.capacity_standing,
		price_per_head_min_pence: has("pricePerHeadMinPence")
			? optionalInteger(body.pricePerHeadMinPence, "Minimum price per head (pence)", 0, VENUE_PRICE_MAX_PENCE)
			: current.price_per_head_min_pence,
		price_per_head_max_pence: has("pricePerHeadMaxPence")
			? optionalInteger(body.pricePerHeadMaxPence, "Maximum price per head (pence)", 0, VENUE_PRICE_MAX_PENCE)
			: current.price_per_head_max_pence,
		private_hire: current.private_hire,
	};
	if (has("privateHire")) {
		if (typeof body.privateHire !== "boolean") throw apiError(400, "Private hire must be true or false.");
		next.private_hire = body.privateHire ? 1 : 0;
	}
	next.website_domain = websiteRegistrableDomain(next.website) ?? null;
	if (next.price_per_head_min_pence !== null && next.price_per_head_max_pence !== null &&
		next.price_per_head_min_pence > next.price_per_head_max_pence) {
		throw apiError(400, "The minimum price per head can't be more than the maximum.");
	}
	return next;
}

/* ----- Search integration ----- */

export interface LiveVenueProfile {
	id: string;
	source_key: string | null;
	name: string;
	lat: number;
	lon: number;
	address: string | null;
	website: string | null;
	phone: string | null;
	venue_type: VenueType;
	category: string;
	description: string | null;
	capacity_seated: number | null;
	capacity_standing: number | null;
	price_per_head_min_pence: number | null;
	price_per_head_max_pence: number | null;
	private_hire: number;
}

/** Most live profiles considered for one search (bounded query). */
export const MAX_LIVE_PROFILES_PER_SEARCH = 200;
/** Most venues injected per type that aren't in the map results. */
export const MAX_INJECTED_PER_TYPE = 5;

/** Live profiles inside the search circle's bounding box. */
export async function loadLiveProfilesNear(db: D1Database, latitude: number, longitude: number, radiusKm: number): Promise<LiveVenueProfile[]> {
	const latDelta = radiusKm / 111;
	const lonScale = Math.max(Math.cos(latitude * Math.PI / 180), 0.01);
	const lonDelta = radiusKm / (111 * lonScale);
	const { results } = await db.prepare(`
		SELECT v.id, v.source_key, v.name, v.lat, v.lon, v.address, v.website, v.phone, v.venue_type, v.category, v.description,
			v.capacity_seated, v.capacity_standing, v.price_per_head_min_pence, v.price_per_head_max_pence, v.private_hire
		FROM venues v
		WHERE ${liveVenueSql("v")} AND v.lat BETWEEN ? AND ? AND v.lon BETWEEN ? AND ?
		-- Nearest first (equirectangular approximation: good enough to pick the closest few hundred).
		ORDER BY (v.lat - ?) * (v.lat - ?) + ((v.lon - ?) * ?) * ((v.lon - ?) * ?), v.id LIMIT ?
	`).bind(latitude - latDelta, latitude + latDelta, longitude - lonDelta, longitude + lonDelta,
		latitude, latitude, longitude, lonScale, longitude, lonScale, MAX_LIVE_PROFILES_PER_SEARCH)
		.all<LiveVenueProfile>();
	return results;
}

/** The fields a live profile adds to a search result. */
export function profileAugment(profile: LiveVenueProfile): VenueProfileAugment {
	const augment: VenueProfileAugment = { venueId: profile.id, verified: true, privateHire: profile.private_hire === 1 };
	if (profile.description) augment.description = profile.description;
	if (profile.capacity_seated !== null) augment.capacitySeated = profile.capacity_seated;
	if (profile.capacity_standing !== null) augment.capacityStanding = profile.capacity_standing;
	if (profile.price_per_head_min_pence !== null || profile.price_per_head_max_pence !== null) {
		augment.pricePerHead = { minPence: profile.price_per_head_min_pence, maxPence: profile.price_per_head_max_pence };
	}
	return augment;
}

export type SearchVenue = CachedVenue & { sourceKey?: string } & Partial<VenueProfileAugment>;

export interface ProfileMergeSearch {
	latitude: number;
	longitude: number;
	radiusKm: number;
	groupSize: number;
	types: VenueType[];
	/**
	 * The categories searched for each type when the search narrowed them (e.g. "Italian", "bowling"):
	 * a profile is then injected only when its category matches. Omit a type to accept any category.
	 */
	categoriesByType: Partial<Record<VenueType, string[]>>;
}

function categoryMatches(category: string, requested: string[]): boolean {
	return requested.some((item) => category === item || category.startsWith(`${item}.`));
}

function sortMerged(first: SearchVenue, second: SearchVenue): number {
	const capacity = (venue: SearchVenue) => profileCapacity(venue) ?? (/^\d+$/.test(venue.tags.capacity ?? "") ? Number(venue.tags.capacity) : undefined);
	const firstCapacity = capacity(first);
	const secondCapacity = capacity(second);
	if (firstCapacity !== undefined && secondCapacity === undefined) return -1;
	if (firstCapacity === undefined && secondCapacity !== undefined) return 1;
	if (first.distance !== second.distance) return first.distance - second.distance;
	return first.tags.name.localeCompare(second.tags.name);
}

/**
 * Applies live profiles to (cached) search results without mutating them:
 * - a result whose sourceKey matches a profile gains the profile fields (verified: true), or is dropped
 *   when the profile's stated capacity is below the group size;
 * - a live profile with no match (a venue created by a business, or a map venue outside the provider's
 *   top results) is injected when it is inside the radius, of a requested type and category, and big
 *   enough — at most {@link MAX_INJECTED_PER_TYPE} per type.
 * Lists are re-sorted with the search's usual order (known capacity first, then distance).
 */
export function mergeVenueProfiles<T extends CachedVenue>(
	results: Record<VenueType, T[]>,
	profiles: LiveVenueProfile[],
	search: ProfileMergeSearch,
): Record<VenueType, SearchVenue[]> {
	const bySourceKey = new Map(profiles.filter((profile) => profile.source_key).map((profile) => [profile.source_key!, profile]));
	const matched = new Set<string>();
	const merged = {} as Record<VenueType, SearchVenue[]>;
	for (const type of venueTypes) {
		const list = (results[type] ?? []) as SearchVenue[];
		let changed = false;
		const next: SearchVenue[] = [];
		for (const venue of list) {
			const profile = typeof venue.sourceKey === "string" ? bySourceKey.get(venue.sourceKey) : undefined;
			if (!profile) {
				next.push(venue);
				continue;
			}
			matched.add(profile.id);
			changed = true;
			const augment = profileAugment(profile);
			const capacity = profileCapacity(augment);
			if (capacity !== undefined && capacity < search.groupSize) continue;
			next.push({ ...venue, ...augment });
		}
		merged[type] = changed ? next : list;
	}

	for (const type of search.types) {
		const requested = search.categoriesByType[type];
		const injected = profiles
			.filter((profile) => !matched.has(profile.id) && profile.venue_type === type &&
				(requested === undefined || categoryMatches(profile.category, requested)))
			.map((profile) => ({ profile, distance: distanceBetween(search.latitude, search.longitude, profile.lat, profile.lon) }))
			.filter(({ profile, distance }) => {
				const capacity = profileCapacity({ capacitySeated: profile.capacity_seated, capacityStanding: profile.capacity_standing });
				return distance <= search.radiusKm * 1000 && (capacity === undefined || capacity >= search.groupSize);
			})
			.sort((first, second) => first.distance - second.distance)
			.slice(0, MAX_INJECTED_PER_TYPE)
			.map(({ profile, distance }): SearchVenue => {
				matched.add(profile.id);
				const augment = profileAugment(profile);
				const capacity = profileCapacity(augment);
				const categoryName = profile.category.split(".").at(-1) ?? "venue";
				return {
					id: `venue:${profile.id}`,
					...(profile.source_key && isVenueSourceKey(profile.source_key) ? { sourceKey: profile.source_key } : {}),
					type: "node",
					lat: profile.lat,
					lon: profile.lon,
					distance,
					address: profile.address ?? "",
					category: venueCategoryLabel(type, profile.category).toLocaleLowerCase("en-GB"),
					tags: {
						name: profile.name,
						amenity: profile.category.startsWith("catering.") || profile.category.startsWith("adult.") ? categoryName : undefined,
						leisure: profile.category.startsWith("entertainment") ? categoryName : undefined,
						"addr:street": undefined,
						"addr:housenumber": undefined,
						"addr:city": undefined,
						"addr:postcode": undefined,
						website: profile.website ?? undefined,
						phone: profile.phone ?? undefined,
						capacity: capacity !== undefined ? String(capacity) : undefined,
						price: undefined,
					},
					...augment,
				};
			});
		if (injected.length) merged[type] = [...merged[type], ...injected].sort(sortMerged);
	}
	return merged;
}

/**
 * The search route's one call: live profiles merged into (cached) results. Best effort — a profile
 * lookup failure returns the results unchanged rather than failing the search.
 */
export async function withVenueProfiles<T extends CachedVenue>(
	db: D1Database | undefined,
	results: Record<VenueType, T[]>,
	search: Omit<ProfileMergeSearch, "categoriesByType"> & { intent: SearchIntent },
): Promise<Record<VenueType, SearchVenue[]>> {
	if (!db) return results;
	try {
		const profiles = await loadLiveProfilesNear(db, search.latitude, search.longitude, search.radiusKm);
		if (profiles.length === 0) return results;
		const categoriesByType: Partial<Record<VenueType, string[]>> = {};
		for (const type of search.types) {
			const requested = requestedCategories(type, search.intent);
			const defaults = defaultCategoriesByType[type];
			const narrowed = requested.length !== defaults.length || requested.some((category) => !defaults.includes(category));
			if (narrowed) categoriesByType[type] = requested;
		}
		return mergeVenueProfiles(results, profiles, { ...search, categoriesByType });
	} catch (error) {
		console.error("venues: profile merge failed", error instanceof Error ? error.message : "");
		return results;
	}
}

/**
 * Shared searches: re-applies CURRENT live profiles to stored results (whose profile fields were
 * stripped on save, src/shared/venue-profile.ts stripProfileFields). Matches by sourceKey, or by the
 * "venue:<uuid>" id of an injected venue. Only augments: nothing is dropped or injected. Best effort.
 *
 * Snapshot venues are client-written, so a matched venue's displayed identity (name, address, website,
 * phone, position, category, capacity/price tags) is REPLACED from the trusted profile row: a forged
 * entry carrying a real sourceKey can't wear the "Verified venue" badge under someone else's details.
 * `centre` (the snapshot's search centre) recomputes the distance.
 */
export async function applyLiveProfiles<T extends CachedVenue>(
	db: D1Database,
	results: Record<VenueType, T[]>,
	centre?: { lat: number; lon: number },
): Promise<Record<VenueType, SearchVenue[]>> {
	const all = venueTypes.flatMap((type) => results[type] ?? []) as SearchVenue[];
	const sourceKeys = [...new Set(all.map((venue) => venue.sourceKey).filter((key): key is string => isVenueSourceKey(key)))].slice(0, 300);
	const venueIds = [...new Set(all.map((venue) => /^venue:([\da-f-]{36})$/.exec(venue.id)?.[1]).filter((id): id is string => !!id))].slice(0, 300);
	if (sourceKeys.length === 0 && venueIds.length === 0) return results;
	try {
		// Two JSON parameters, never one per key: D1 allows at most 100 bound parameters per statement.
		const { results: profiles } = await db.prepare(`
			SELECT v.id, v.source_key, v.name, v.lat, v.lon, v.address, v.website, v.phone, v.venue_type, v.category, v.description,
				v.capacity_seated, v.capacity_standing, v.price_per_head_min_pence, v.price_per_head_max_pence, v.private_hire
			FROM venues v
			WHERE ${liveVenueSql("v")} AND (v.source_key IN (SELECT value FROM json_each(?)) OR v.id IN (SELECT value FROM json_each(?)))
		`).bind(JSON.stringify(sourceKeys), JSON.stringify(venueIds)).all<LiveVenueProfile>();
		if (profiles.length === 0) return results;
		const bySourceKey = new Map(profiles.filter((profile) => profile.source_key).map((profile) => [profile.source_key!, profile]));
		const byId = new Map(profiles.map((profile) => [profile.id, profile]));
		const merged = {} as Record<VenueType, SearchVenue[]>;
		for (const type of venueTypes) {
			merged[type] = ((results[type] ?? []) as SearchVenue[]).map((venue) => {
				const profile = (venue.sourceKey && bySourceKey.get(venue.sourceKey)) || byId.get(venue.id.replace(/^venue:/, ""));
				return profile ? { ...trustedIdentity(venue, profile, type, centre), ...profileAugment(profile) } : venue;
			});
		}
		return merged;
	} catch (error) {
		console.error("venues: snapshot profile merge failed", error instanceof Error ? error.message : "");
		return results;
	}
}

/** A stored result with every displayed identity field replaced from the trusted profile row. */
function trustedIdentity(venue: SearchVenue, profile: LiveVenueProfile, type: VenueType, centre?: { lat: number; lon: number }): SearchVenue {
	const capacity = profileCapacity({ capacitySeated: profile.capacity_seated, capacityStanding: profile.capacity_standing });
	const categoryName = profile.category.split(".").at(-1) ?? "venue";
	return {
		id: venue.id,
		...(profile.source_key ? { sourceKey: profile.source_key } : {}),
		type: "node",
		lat: profile.lat,
		lon: profile.lon,
		distance: centre ? distanceBetween(centre.lat, centre.lon, profile.lat, profile.lon) : venue.distance,
		address: profile.address ?? "",
		category: venueCategoryLabel(type, profile.category).toLocaleLowerCase("en-GB"),
		tags: {
			name: profile.name,
			amenity: profile.category.startsWith("catering.") || profile.category.startsWith("adult.") ? categoryName : undefined,
			leisure: profile.category.startsWith("entertainment") ? categoryName : undefined,
			"addr:street": undefined,
			"addr:housenumber": undefined,
			"addr:city": undefined,
			"addr:postcode": undefined,
			website: profile.website ?? undefined,
			phone: profile.phone ?? undefined,
			capacity: capacity !== undefined ? String(capacity) : undefined,
			price: undefined,
		},
	};
}

/* ----- Account deletion ----- */

/**
 * What deleting an account means for its venues. `blocker` is a 409 message (an owned venue with a
 * paid listing still running — billing should cancel it first); `statements` run in the deletion
 * batch BEFORE the users row is deleted:
 * - venues the account created that were never approved and that nobody else manages are deleted;
 * - other venues it owns become ownerless: back to pending_review (reason 'orphaned') and a comped
 *   listing is dropped, until a site admin assigns a new owner (POST /api/admin/venues/:id/owner).
 * Manager rows and claims cascade with the account.
 */
export async function venueAccountDeletion(db: D1Database, userId: string): Promise<{ blocker?: string; statements: D1PreparedStatement[] }> {
	const paid = await db.prepare(`
		SELECT COUNT(*) AS n FROM venue_managers m JOIN venues v ON v.id = m.venue_id
		WHERE m.user_id = ? AND m.role = 'owner' AND v.listing_status = 'active' AND v.listing_active_until > ?
	`).bind(userId, Date.now()).first<number>("n");
	if (paid) {
		return {
			blocker: paid === 1
				? "Your venue has a paid listing running. Cancel it first (For venues → your venue), then delete your account."
				: `${paid} of your venues have paid listings running. Cancel them first (For venues), then delete your account.`,
			statements: [],
		};
	}
	return {
		statements: [
			db.prepare(`
				DELETE FROM venues WHERE created_by_user_id = ? AND reviewed_at IS NULL
				AND NOT EXISTS (SELECT 1 FROM venue_managers m WHERE m.venue_id = venues.id AND m.user_id <> ?)
			`).bind(userId, userId),
			db.prepare(`
				UPDATE venues SET status = CASE WHEN status = 'rejected' THEN status ELSE 'pending_review' END,
					review_reason = CASE WHEN status = 'rejected' THEN review_reason ELSE 'orphaned' END,
					listing_status = CASE WHEN listing_status = 'comped' THEN 'inactive' ELSE listing_status END,
					updated_at = ?
				WHERE id IN (SELECT venue_id FROM venue_managers WHERE user_id = ? AND role = 'owner')
			`).bind(Date.now(), userId),
		],
	};
}
