/**
 * Venue-search parameters shared by the Worker and the client: the allowed search radii and the
 * optional "search near a venue" anchor stored with shared searches.
 */

/** Allowed search radii in kilometres, smallest first. */
export const RADIUS_OPTIONS_KM = [0.5, 1, 2, 5, 10, 20] as const;
export type RadiusKm = typeof RADIUS_OPTIONS_KM[number];

/** Default radius when searching near a venue. */
export const ANCHOR_DEFAULT_RADIUS_KM: RadiusKm = 1;

export const ANCHOR_LIMITS = { name: 200, venueId: 200 } as const;

export function isRadiusKm(value: unknown): value is RadiusKm {
	return typeof value === "number" && (RADIUS_OPTIONS_KM as readonly number[]).includes(value);
}

/** "0.5, 1, 2, 5, 10, or 20 km" for error messages. */
export const radiusOptionsSentence = `${RADIUS_OPTIONS_KM.slice(0, -1).join(", ")}, or ${RADIUS_OPTIONS_KM[RADIUS_OPTIONS_KM.length - 1]} km`;

/** "500 m" below a kilometre, otherwise "2 km". */
export function formatRadius(radiusKm: number): string {
	return radiusKm < 1 ? `${Math.round(radiusKm * 1000)} m` : `${radiusKm} km`;
}

/**
 * The centre of a "search near a venue" search. `venueId` is present when the anchor is a venue result
 * (or an itinerary item that came from one); places typed into the itinerary have none.
 */
export interface SearchAnchor {
	name: string;
	venueId?: string;
	lat: number;
	lon: number;
	/** The town search this anchor search came from, so "Back to <town> search" can repeat it. */
	from?: AnchorTownSearch;
}

export interface AnchorTownSearch {
	types: ("activities" | "food" | "drinks")[];
	radiusKm: RadiusKm;
}

const ANCHOR_KEYS = new Set(["name", "venueId", "lat", "lon", "from"]);
const TOWN_SEARCH_KEYS = new Set(["types", "radiusKm"]);
const TOWN_SEARCH_TYPES = ["activities", "food", "drinks"];

function parseTownSearch(value: unknown): AnchorTownSearch | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).some((key) => !TOWN_SEARCH_KEYS.has(key))) return undefined;
	const { types, radiusKm } = record;
	if (!Array.isArray(types) || types.length < 1 || types.length > TOWN_SEARCH_TYPES.length ||
		types.some((type) => typeof type !== "string" || !TOWN_SEARCH_TYPES.includes(type)) ||
		new Set(types).size !== types.length || !isRadiusKm(radiusKm)) return undefined;
	return { types: [...types] as AnchorTownSearch["types"], radiusKm };
}
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Strictly validates an anchor: exactly the known keys, a non-blank single-line name, an optional
 * non-blank venue id and in-range coordinates. Returns the normalised anchor, or undefined if invalid.
 */
export function parseSearchAnchor(value: unknown): SearchAnchor | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
	const record = value as Record<string, unknown>;
	if (Object.keys(record).some((key) => !ANCHOR_KEYS.has(key))) return undefined;
	const { name, venueId, lat, lon } = record;
	if (typeof name !== "string" || CONTROL_CHARACTERS.test(name)) return undefined;
	const trimmedName = name.trim();
	if (!trimmedName || trimmedName.length > ANCHOR_LIMITS.name) return undefined;
	if (venueId !== undefined && (typeof venueId !== "string" || !venueId.trim() ||
		venueId.length > ANCHOR_LIMITS.venueId || CONTROL_CHARACTERS.test(venueId))) return undefined;
	if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) return undefined;
	if (typeof lon !== "number" || !Number.isFinite(lon) || lon < -180 || lon > 180) return undefined;
	const from = record.from === undefined ? undefined : parseTownSearch(record.from);
	if (record.from !== undefined && !from) return undefined;
	return { name: trimmedName, ...(venueId !== undefined ? { venueId } : {}), lat, lon, ...(from ? { from } : {}) };
}

// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS_GLOBAL = /[\u0000-\u001f\u007f]+/g;

/** Removes control characters (e.g. a newline in a provider's venue name) so a name passes validation. */
export function cleanAnchorText(value: string): string {
	return value.replace(CONTROL_CHARACTERS_GLOBAL, " ").replace(/\s+/g, " ").trim();
}

/**
 * Grid step (degrees) for snapping a map-area search centre so nearby moves share cached results: at
 * most a tenth of the radius (≈ 55 m at 0.5 km), and never coarser than the original 0.005°.
 */
export function searchCentreStep(radiusKm: number): number {
	return Math.min(0.005, radiusKm / 1000);
}
