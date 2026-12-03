/**
 * Stable venue identity, shared by the Worker and the client.
 *
 * Every venue search result carries a `sourceKey`: the identity of the underlying map place, stable
 * across searches, caches and Geoapify place_id changes when the place comes from OpenStreetMap.
 *
 *   "osm:node/123" | "osm:way/123" | "osm:relation/123"  — OpenStreetMap element (preferred)
 *   "geoapify:<place_id>"                                 — fallback when the raw OSM id is missing
 *
 * `venues.source_key` (migrations/0014_venue_profiles.sql) stores the same string, so business profiles,
 * enrichment and billing can join on it.
 */

export const MAX_SOURCE_KEY_LENGTH = 220;

const osmTypes: Record<string, "node" | "way" | "relation"> = {
	n: "node", node: "node", N: "node",
	w: "way", way: "way", W: "way",
	r: "relation", relation: "relation", R: "relation",
};

const sourceKeyPattern = /^(?:osm:(?:node|way|relation)\/[1-9]\d{0,15}|geoapify:[A-Za-z0-9_-]{1,200})$/;
const placeIdPattern = /^[A-Za-z0-9_-]{1,200}$/;

/** True for a well-formed source key (see the module comment). */
export function isVenueSourceKey(value: unknown): value is string {
	return typeof value === "string" && value.length <= MAX_SOURCE_KEY_LENGTH && sourceKeyPattern.test(value);
}

/** True for a plausible Geoapify place_id (hex today; letters, digits, "-" and "_" accepted). */
export function isGeoapifyPlaceId(value: unknown): value is string {
	return typeof value === "string" && placeIdPattern.test(value);
}

function osmId(value: unknown): string | undefined {
	if (typeof value === "number") {
		if (!Number.isSafeInteger(value) || value === 0) return undefined;
		return String(Math.abs(value)); // Some sources write relations as negative ids.
	}
	if (typeof value === "string" && /^-?[1-9]\d{0,15}$/.test(value.trim())) return value.trim().replace(/^-/, "");
	return undefined;
}

/**
 * The source key for a Geoapify place: from `datasource.raw.osm_type`/`osm_id` when present, else
 * `geoapify:<place_id>`. Undefined when neither is usable.
 */
export function venueSourceKey(placeId: unknown, raw: unknown): string | undefined {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		const record = raw as Record<string, unknown>;
		const type = typeof record.osm_type === "string" ? osmTypes[record.osm_type.trim()] : undefined;
		const id = osmId(record.osm_id);
		if (type && id) {
			const key = `osm:${type}/${id}`;
			if (isVenueSourceKey(key)) return key;
		}
	}
	if (isGeoapifyPlaceId(placeId)) return `geoapify:${placeId}`;
	return undefined;
}
