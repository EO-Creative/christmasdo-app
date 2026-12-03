/**
 * Ranks venue candidates by how well they fit the intent's keywords and example venues, and excludes the
 * example venues themselves. Works on raw Geoapify properties (names + OSM tags in datasource.raw).
 */
import { knownReferenceVenue, type SearchIntent } from "../../shared/search-intent.ts";
import { cuisineCategoriesFromTag, placeHasKeyword } from "../../shared/venue-taxonomy.ts";
import { normaliseVenueName, venueNameMatches } from "./reference-venues.ts";
import { isRecord } from "./validation.ts";

const KEYWORD_POINTS = 2;
const SHARED_CATEGORY_POINTS = 3;
const SHARED_CUISINE_TAG_POINTS = 2;

function placeParts(properties: unknown) {
	const place = isRecord(properties) ? properties : {};
	const name = typeof place.name === "string" ? place.name : "";
	const categories = Array.isArray(place.categories) ? place.categories.filter((item): item is string => typeof item === "string") : [];
	const raw = isRecord(place.datasource) && isRecord(place.datasource.raw) ? place.datasource.raw : {};
	const placeId = typeof place.place_id === "string" ? place.place_id : "";
	return { name, categories, raw, placeId };
}

/**
 * True for a place that is one of the user's example venues: the matched place itself (Geoapify id); any
 * branch of a well-known chain; or, for a venue matched nearby, a place with exactly its name. An
 * unidentified name never excludes anything.
 */
export function isReferencePlace(properties: unknown, intent: Pick<SearchIntent, "referenceVenues">): boolean {
	const references = intent.referenceVenues ?? [];
	if (!references.length) return false;
	const { name, placeId } = placeParts(properties);
	return references.some((reference) => {
		if (reference.placeId && reference.placeId === placeId) return true;
		if (!name) return false;
		// Curated chains: every branch ("Flight Club Shoreditch"). A one-off venue matched nearby: the exact
		// name only, so "like The Crown" never hides "Rose and Crown" or "Crown Inn".
		if (reference.source !== "unknown" && knownReferenceVenue(reference.name)) return venueNameMatches(name, reference.name);
		return reference.source === "nearby" && normaliseVenueName(name) === normaliseVenueName(reference.name);
	});
}

/**
 * The same check for a finished result, including business-profile venues merged after the search
 * ("venue:<uuid>" ids): matched by the reference's place id or source key, then by the name rules above.
 */
export function isReferenceResult(
	venue: { id: string; sourceKey?: string; tags: { name?: string } },
	intent: Pick<SearchIntent, "referenceVenues">,
): boolean {
	const references = intent.referenceVenues ?? [];
	if (!references.length) return false;
	if (references.some((reference) => reference.sourceKey && reference.sourceKey === venue.sourceKey)) return true;
	return isReferencePlace({ name: venue.tags.name, place_id: venue.id }, intent);
}

/** Higher is a better match. 0 when the intent has no keywords or example venues. */
export function similarityScore(properties: unknown, intent: Pick<SearchIntent, "keywords" | "referenceVenues">): number {
	const keywords = intent.keywords ?? [];
	const references = (intent.referenceVenues ?? []).filter((reference) => reference.source !== "unknown");
	if (!keywords.length && !references.length) return 0;
	const { name, categories, raw } = placeParts(properties);
	let score = keywords.filter((id) => placeHasKeyword(id, name, raw)).length * KEYWORD_POINTS;
	const cuisines = cuisineCategoriesFromTag(raw.cuisine);
	for (const reference of references) {
		const shared = reference.categories.filter((id) => categories.some((category) => category === id || category.startsWith(`${id}.`)));
		score += Math.min(shared.length, 2) * SHARED_CATEGORY_POINTS;
		if (cuisines.some((id) => reference.categories.includes(id) && !shared.includes(id))) score += SHARED_CUISINE_TAG_POINTS;
	}
	return score;
}

/** Orders scored candidates: best match first, then the existing order (capacity known, distance, name). */
export function rankCandidates<T>(candidates: Array<{ venue: T; score: number }>, tieBreak: (first: T, second: T) => number): T[] {
	return [...candidates].sort((first, second) => second.score - first.score || tieBreak(first.venue, second.venue)).map(({ venue }) => venue);
}
