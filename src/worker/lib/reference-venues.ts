/**
 * Resolves "somewhere like X" example venues near the search location with Geoapify (free tier):
 * Places API filtered by name, then geocoding + Place Details as a fallback. Bounded: at most three names,
 * three requests per name, a short timeout per request and an overall deadline.
 */
import type { ReferenceVenue, VenueType } from "../../shared/search-intent.ts";
import { MAX_REFERENCE_VENUES } from "../../shared/search-intent.ts";
import { cuisineCategoriesFromTag, keywordsFromPlaceTags, taxonomyIdsForPlaceCategories } from "../../shared/venue-taxonomy.ts";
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
	const addressText = [properties.address_line2, properties.formatted, properties.address_line1]
		.find((part): part is string => typeof part === "string" && part.trim().length > 0);
	const address = addressText?.replace(/[\p{Cc}<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 200);
	return {
		name, source: "nearby", types, categories: ids, keywords: keywordsFromPlaceTags(raw).slice(0, 8),
		...(placeId ? { placeId } : {}), ...(address ? { address } : {}),
	};
}

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
	const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]) });
	if (!response.ok) return undefined;
	return response.json();
}

function features(data: unknown): unknown[] {
	return isRecord(data) && Array.isArray(data.features) ? data.features : [];
}

async function findOne(name: string, lookup: ReferenceLookup, signal: AbortSignal): Promise<ReferenceVenue | undefined> {
	const { apiKey, latitude, longitude } = lookup;
	const circle = `circle:${longitude},${latitude},${REFERENCE_SEARCH_RADIUS_M}`;
	const proximity = `proximity:${longitude},${latitude}`;
	const places = await getJson(`https://api.geoapify.com/v2/places?${new URLSearchParams({
		apiKey, categories: placeCategories, name, filter: circle, bias: proximity, limit: "5", lang: "en",
	})}`, signal).catch(() => undefined);
	for (const feature of features(places)) {
		const venue = referenceFromPlace(name, isRecord(feature) ? feature.properties : undefined);
		if (venue) return venue;
	}

	// Fallback: free-text geocoding (finds names the Places filter misses), then the place's details.
	const geocoded = await getJson(`https://api.geoapify.com/v1/geocode/search?${new URLSearchParams({
		apiKey, text: name, filter: circle, bias: proximity, limit: "3", lang: "en",
	})}`, signal).catch(() => undefined);
	const match = features(geocoded).map((feature) => isRecord(feature) ? feature.properties : undefined)
		.find((properties) => isRecord(properties) && typeof properties.name === "string" && typeof properties.place_id === "string" &&
			venueNameMatches(properties.name, name));
	if (!isRecord(match) || typeof match.place_id !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(match.place_id)) return undefined;
	const details = await getJson(`https://api.geoapify.com/v2/place-details?${new URLSearchParams({
		apiKey, id: match.place_id, features: "details", lang: "en",
	})}`, signal).catch(() => undefined);
	for (const feature of features(details)) {
		const venue = referenceFromPlace(name, isRecord(feature) ? feature.properties : undefined);
		if (venue) return venue;
	}
	return undefined;
}

/** Looks up each name near the location. Never throws; unresolved names are undefined. */
export async function findNearbyReferences(names: string[], lookup: ReferenceLookup): Promise<Array<ReferenceVenue | undefined>> {
	const controller = new AbortController();
	const deadline = setTimeout(() => controller.abort(), OVERALL_DEADLINE_MS);
	try {
		return await Promise.all(names.slice(0, MAX_REFERENCE_VENUES).map((name) =>
			findOne(name, lookup, controller.signal).catch(() => undefined)));
	} finally {
		clearTimeout(deadline);
	}
}
