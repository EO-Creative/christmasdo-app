/** Shared-search snapshot validation and loading. */
import { isSearchIntent, type SearchIntent, type VenueType } from "../../shared/search-intent.ts";
import { venueTypes, type NormalizedVenue } from "./geoapify.ts";
import { isRecord } from "./validation.ts";
import { isRadiusKm, parseSearchAnchor, type SearchAnchor } from "../../shared/venue-search.ts";
import { stripProfileFields } from "../../shared/venue-profile.ts";

export type SearchSnapshot = {
	location: { label: string; lat: number; lon: number };
	groupSize: number;
	radiusKm: number;
	types: VenueType[];
	prompt?: string;
	intent?: SearchIntent;
	/** "Search near a venue": the search centre. `location` stays the original town/city search. */
	anchor?: SearchAnchor;
	results: Record<VenueType, NormalizedVenue[]>;
};

export function isValidVenue(value: unknown): value is NormalizedVenue {
	if (!isRecord(value) || typeof value.id !== "string" || value.id.length < 1 || value.id.length > 200) return false;
	if (!isRecord(value.tags) || typeof value.tags.name !== "string" || !value.tags.name.trim() || value.tags.name.length > 200) return false;
	if (value.type !== "node" || typeof value.lat !== "number" || typeof value.lon !== "number") return false;
	if (value.distance !== undefined && (typeof value.distance !== "number" || !Number.isFinite(value.distance) || value.distance < 0)) return false;
	if ([value.address, value.category].some((field) => field !== undefined && typeof field !== "string")) return false;
	if (Object.values(value.tags).some((field) => field !== undefined && typeof field !== "string")) return false;
	return Number.isFinite(value.lat) && value.lat >= -90 && value.lat <= 90 &&
		Number.isFinite(value.lon) && value.lon >= -180 && value.lon <= 180;
}

export function validateSnapshot(value: unknown): SearchSnapshot | undefined {
	if (!isRecord(value) || !isRecord(value.location) || !isRecord(value.results)) return undefined;
	const { location } = value;
	if (value.prompt !== undefined && (typeof value.prompt !== "string" || value.prompt.length > 500)) return undefined;
	if (value.intent !== undefined && !isSearchIntent(value.intent)) return undefined;
	if (typeof location.label !== "string" || !location.label.trim() || location.label.length > 200) return undefined;
	if (typeof location.lat !== "number" || typeof location.lon !== "number") return undefined;
	const latitude = location.lat;
	const longitude = location.lon;
	if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) return undefined;
	if (!Number.isSafeInteger(value.groupSize) || Number(value.groupSize) < 1 || Number(value.groupSize) > 10000) return undefined;
	if (!isRadiusKm(value.radiusKm)) return undefined;
	// Optional and backward compatible: snapshots saved before anchors simply have no `anchor` key.
	const anchor = value.anchor === undefined ? undefined : parseSearchAnchor(value.anchor);
	if (value.anchor !== undefined && !anchor) return undefined;
	if (!Array.isArray(value.types) || value.types.length < 1 || value.types.length > venueTypes.length ||
		value.types.some((type) => typeof type !== "string" || !venueTypes.includes(type as VenueType)) ||
		new Set(value.types).size !== value.types.length) return undefined;

	const types = value.types as VenueType[];
	let venueCount = 0;
	const results = {} as Record<VenueType, NormalizedVenue[]>;
	for (const type of venueTypes) {
		const venues = value.results[type];
		if (!Array.isArray(venues) || venues.length > 200 || venues.some((venue) => !isValidVenue(venue))) return undefined;
		venueCount += venues.length;
		// Venue business profile fields are never trusted from a client: they are re-applied from the
		// database when the search is read (GET /api/searches/:id).
		results[type] = (venues as NormalizedVenue[]).map(stripProfileFields);
	}
	if (venueCount > 600 || venueTypes.some((type) => !types.includes(type) && results[type].length > 0)) return undefined;

	return {
		location: { label: location.label.trim(), lat: latitude, lon: longitude },
		groupSize: Number(value.groupSize),
		radiusKm: value.radiusKm,
		types,
		...(typeof value.prompt === "string" && value.prompt.trim() ? { prompt: value.prompt.trim() } : {}),
		...(isSearchIntent(value.intent) ? { intent: value.intent } : {}),
		...(anchor ? { anchor } : {}),
		results,
	};
}

export function snapshotHasVenue(snapshot: SearchSnapshot, venueId: string): boolean {
	return venueTypes.some((type) => snapshot.results[type].some((venue) => venue.id === venueId));
}

export async function readSearch(db: D1Database, id: string): Promise<{ snapshot: SearchSnapshot; createdAt: number } | undefined> {
	const row = await db.prepare("SELECT search_json, created_at FROM searches WHERE id = ?")
		.bind(id)
		.first<{ search_json: string; created_at: number }>();
	if (!row) return undefined;
	try {
		const snapshot = validateSnapshot(JSON.parse(row.search_json));
		return snapshot ? { snapshot, createdAt: row.created_at } : undefined;
	} catch {
		return undefined;
	}
}
