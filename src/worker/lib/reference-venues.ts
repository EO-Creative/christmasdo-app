/**
 * Resolves "somewhere like X" example venues near the search location with Geoapify (free tier):
 * Places API filtered by name, then geocoding + Place Details as a fallback. Bounded: at most three names,
 * three requests per name, a short timeout per request and an overall deadline.
 */
import type { ReferenceVenue, VenueType } from "../../shared/search-intent.ts";
import { isReferenceVenue, MAX_REFERENCE_VENUES } from "../../shared/search-intent.ts";
import { cuisineCategoriesFromTag, keywordsFromPlaceTags, taxonomyIdsForPlaceCategories } from "../../shared/venue-taxonomy.ts";
import { venueSourceKey } from "../../shared/venue-key.ts";
import { isRecord } from "./validation.ts";

/** Search this far around the location for the named venue (it does not have to be inside the search radius). */
export const REFERENCE_SEARCH_RADIUS_M = 30_000;
const REQUEST_TIMEOUT_MS = 4_000;
const OVERALL_DEADLINE_MS = 7_000;
const placeCategories = "catering,entertainment,leisure,sport,adult.nightclub,adult.casino";

export interface ReferenceLookup {
	apiKey: string;
	latitude: number;
	longitude: number;
}

export function normaliseVenueName(name: string): string {
	return name.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/&/g, " and ").replace(/['’]/g, "")
		.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/^the\s+/, "").trim();
}

/** "Flight Club" matches "Flight Club Victoria" and "The Flight Club"; short names must match exactly. */
export function venueNameMatches(placeName: string, referenceName: string): boolean {
	const place = normaliseVenueName(placeName);
	const reference = normaliseVenueName(referenceName);
	if (!place || !reference) return false;
	if (place === reference) return true;
	if (reference.length < 4) return false;
	return ` ${place} `.includes(` ${reference} `);
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function typesForPlaceCategories(categories: string[]): VenueType[] {
	const types = new Set<VenueType>();
	for (const category of categories) {
		if (category.startsWith("catering.restaurant")) types.add("food");
		else if (/^(?:catering\.(?:bar|pub|biergarten|taproom)|adult\.nightclub)(?:\.|$)/.test(category)) types.add("drinks");
		else if (/^(?:entertainment|sport|leisure\.spa|adult\.casino)(?:\.|$)/.test(category)) types.add("activities");
	}
	return (["activities", "food", "drinks"] as VenueType[]).filter((type) => types.has(type));
}

/** A matched Geoapify place as a reference venue (categories from the taxonomy, keywords from OSM tags). */
export function referenceFromPlace(name: string, properties: unknown): ReferenceVenue | undefined {
	if (!isRecord(properties) || typeof properties.name !== "string" || !venueNameMatches(properties.name, name)) return undefined;
	const categories = strings(properties.categories);
	const raw = isRecord(properties.datasource) && isRecord(properties.datasource.raw) ? properties.datasource.raw : {};
	const ids = [...new Set([...taxonomyIdsForPlaceCategories(categories), ...cuisineCategoriesFromTag(raw.cuisine)])].slice(0, 8);
	const types = typesForPlaceCategories([...categories, ...ids]);
	if (!types.length) return undefined;
	const placeId = typeof properties.place_id === "string" && /^[A-Za-z0-9_-]{1,200}$/.test(properties.place_id) ? properties.place_id : undefined;
	const sourceKey = venueSourceKey(properties.place_id, raw);
	const addressText = [properties.address_line2, properties.formatted, properties.address_line1]
		.find((part): part is string => typeof part === "string" && part.trim().length > 0);
	const address = addressText?.replace(/[\p{Cc}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 200);
	return {
		name, source: "nearby", types, categories: ids, keywords: keywordsFromPlaceTags(raw).slice(0, 8),
		...(placeId ? { placeId } : {}), ...(sourceKey ? { sourceKey } : {}), ...(address ? { address } : {}),
	};
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
	const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
	if (!response.ok) throw new Error(`Place lookup failed (${response.status}).`);
	return response.json();
}

function features(data: unknown): unknown[] {
	return isRecord(data) && Array.isArray(data.features) ? data.features : [];
}

/** The venue, null when the provider answered and it is not there, or a thrown error (not cached). */
async function findOne(name: string, lookup: ReferenceLookup, signal: AbortSignal): Promise<ReferenceVenue | null> {
	const { apiKey, latitude, longitude } = lookup;
	const circle = `circle:${longitude},${latitude},${REFERENCE_SEARCH_RADIUS_M}`;
	const proximity = `proximity:${longitude},${latitude}`;
	const places = await getJson(`https://api.geoapify.com/v2/places?${new URLSearchParams({
		apiKey, categories: placeCategories, name, filter: circle, bias: proximity, limit: "5", lang: "en",
	})}`, signal);
	for (const feature of features(places)) {
		const venue = referenceFromPlace(name, isRecord(feature) ? feature.properties : undefined);
		if (venue) return venue;
	}

	// Fallback: free-text geocoding (finds names the Places filter misses), then the place's details.
	const geocoded = await getJson(`https://api.geoapify.com/v1/geocode/search?${new URLSearchParams({
		apiKey, text: name, filter: circle, bias: proximity, limit: "3", lang: "en",
	})}`, signal);
	const match = features(geocoded).map((feature) => isRecord(feature) ? feature.properties : undefined)
		.find((properties) => isRecord(properties) && typeof properties.name === "string" && typeof properties.place_id === "string" &&
			venueNameMatches(properties.name, name));
	if (!isRecord(match) || typeof match.place_id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(match.place_id)) return null;
	const details = await getJson(`https://api.geoapify.com/v2/place-details?${new URLSearchParams({
		apiKey, id: match.place_id, features: "details", lang: "en",
	})}`, signal);
	for (const feature of features(details)) {
		const venue = referenceFromPlace(name, isRecord(feature) ? feature.properties : undefined);
		if (venue) return venue;
	}
	return null;
}

async function withDeadline<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T> {
	const controller = new AbortController();
	const deadline = setTimeout(() => controller.abort(), OVERALL_DEADLINE_MS);
	try {
		return await work(controller.signal);
	} finally {
		clearTimeout(deadline);
	}
}

/** Looks up each name near the location, uncached and unmetered. Never throws; unresolved names are undefined. */
export async function findNearbyReferences(names: string[], lookup: ReferenceLookup): Promise<Array<ReferenceVenue | undefined>> {
	return withDeadline((signal) => Promise.all(names.slice(0, MAX_REFERENCE_VENUES).map((name) =>
		findOne(name, lookup, signal).then((venue) => venue ?? undefined, () => undefined))));
}

// --- Cache and daily cap (D1) --------------------------------------------------------------------------

/** Uncached name lookups per UTC day (each is up to three Geoapify requests). */
export const REFERENCE_LOOKUP_DAILY_LIMIT = 150;
export const REFERENCE_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** "Not found" is remembered for less time: the place data may gain it. */
export const REFERENCE_NOT_FOUND_TTL_MS = 2 * 24 * 60 * 60 * 1000;
export const REFERENCE_CACHE_MAX_ENTRIES = 2000;
/** ~5.5 km grid cells: nearby searches share cached lookups. */
const CELL_DEGREES = 0.05;

export function referenceCacheKey(name: string, latitude: number, longitude: number): string {
	return `v1:${Math.round(latitude / CELL_DEGREES)}:${Math.round(longitude / CELL_DEGREES)}:${normaliseVenueName(name).slice(0, 120)}`;
}

function cachedVenue(name: string, json: unknown): ReferenceVenue | null | undefined {
	if (typeof json !== "string") return undefined;
	try {
		const parsed: unknown = JSON.parse(json);
		if (parsed === null) return null;
		if (!isRecord(parsed)) return undefined;
		const venue = { ...parsed, name };
		return isReferenceVenue(venue) && venue.source === "nearby" ? venue : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Cached, metered lookups: results (including "not found") are cached per name and ~5 km cell for days,
 * and uncached lookups stop for the day at REFERENCE_LOOKUP_DAILY_LIMIT. Without D1 nothing is looked up.
 * Never throws; unresolved names are undefined (the caller falls back to curated or model knowledge).
 */
export async function findNearbyReferencesCached(
	db: D1Database | undefined,
	names: string[],
	lookup: ReferenceLookup,
): Promise<Array<ReferenceVenue | undefined>> {
	const wanted = names.slice(0, MAX_REFERENCE_VENUES);
	if (!db || !wanted.length) return wanted.map(() => undefined);
	const now = Date.now();
	const keys = wanted.map((name) => referenceCacheKey(name, lookup.latitude, lookup.longitude));
	const results: Array<ReferenceVenue | null | undefined> = wanted.map(() => undefined);
	const misses: number[] = [];
	for (const [index, key] of keys.entries()) {
		try {
			const row = await db.prepare("SELECT result_json, expires_at FROM reference_venue_cache WHERE cache_key = ?")
				.bind(key).first<{ result_json: unknown; expires_at: unknown }>();
			const cached = row && typeof row.expires_at === "number" && row.expires_at > now ? cachedVenue(wanted[index], row.result_json) : undefined;
			if (cached !== undefined) results[index] = cached;
			else misses.push(index);
		} catch {
			misses.push(index);
		}
	}

	const allowed: number[] = [];
	const day = new Date(now).toISOString().slice(0, 10);
	for (const index of misses) {
		try {
			const allowance = await db.prepare(`INSERT INTO reference_lookup_usage (day, lookups) VALUES (?, 1)
				ON CONFLICT(day) DO UPDATE SET lookups = lookups + 1 WHERE lookups < ? RETURNING lookups`)
				.bind(day, REFERENCE_LOOKUP_DAILY_LIMIT).first();
			if (allowance) allowed.push(index);
		} catch {
			// Without the counter, do not make unbounded lookups.
		}
	}

	if (allowed.length) {
		const found = await withDeadline((signal) => Promise.all(allowed.map((index) =>
			findOne(wanted[index], lookup, signal).catch(() => undefined))));
		const writes: D1PreparedStatement[] = [];
		for (const [position, index] of allowed.entries()) {
			const venue = found[position];
			results[index] = venue;
			if (venue === undefined) continue; // provider error: try again next time
			// The name is left out of result_json: the cache key holds its normalised form, and the caller's
			// spelling is used on read. Kept 7 days when found, 2 days when not.
			const json = venue ? JSON.stringify({ ...venue, name: undefined }) : "null";
			if (json.length > 2048) continue;
			writes.push(db.prepare(`INSERT INTO reference_venue_cache (cache_key, result_json, expires_at) VALUES (?, ?, ?)
				ON CONFLICT(cache_key) DO UPDATE SET result_json = excluded.result_json, expires_at = excluded.expires_at`)
				.bind(keys[index], json, now + (venue ? REFERENCE_CACHE_TTL_MS : REFERENCE_NOT_FOUND_TTL_MS)));
		}
		if (writes.length) {
			try {
				await db.batch([
					db.prepare("DELETE FROM reference_venue_cache WHERE expires_at <= ?").bind(now),
					...writes,
					db.prepare("DELETE FROM reference_venue_cache WHERE cache_key IN (SELECT cache_key FROM reference_venue_cache ORDER BY expires_at DESC, cache_key ASC LIMIT -1 OFFSET ?)")
						.bind(REFERENCE_CACHE_MAX_ENTRIES),
				]);
			} catch {
				// Cache writes are best effort.
			}
		}
	}
	return results.map((venue) => venue ?? undefined);
}
