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
}

const ANCHOR_KEYS = new Set(["name", "venueId", "lat", "lon"]);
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
	return { name: trimmedName, ...(venueId !== undefined ? { venueId } : {}), lat, lon };
}
