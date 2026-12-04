/**
 * "More about this venue": the details DTO, venue keys and organiser price-report limits, shared by the
 * Worker (src/worker/lib/venue-details.ts, routes/venue-details.ts, routes/venue-prices.ts) and the client
 * (src/react-app/venues/VenueMoreDetails.tsx).
 *
 * A venue is identified by its map `sourceKey` (src/shared/venue-key.ts) or, for a venue that exists only
 * as a business profile (search results with `id: "venue:<uuid>"`), by `venue:<uuid>`.
 */
import { formatPounds } from "./venue-profile.ts";
import { isVenueSourceKey } from "./venue-key.ts";

const profileKeyPattern = /^venue:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** True for a map source key or `venue:<uuid>`. */
export function isVenueDetailsKey(value: unknown): value is string {
	return isVenueSourceKey(value) || (typeof value === "string" && profileKeyPattern.test(value));
}

/** The details key of a search result: its sourceKey, else `venue:<uuid>` for profile-only venues. */
export function venueDetailsKey(venue: { id?: unknown; sourceKey?: unknown }): string | undefined {
	if (isVenueSourceKey(venue.sourceKey)) return venue.sourceKey;
	if (typeof venue.id === "string" && profileKeyPattern.test(venue.id)) return venue.id.toLowerCase();
	return undefined;
}

export type VenueDescriptionSource = "profile" | "osm" | "website" | "wikipedia" | "ai";

export interface VenueFact {
	/** Stable id, e.g. "opening_hours", "cuisine", "wheelchair". */
	key: string;
	label: string;
	value: string;
	/** Only ever an http(s) URL. */
	url?: string;
}

export interface VenueDetailsDto {
	key: string;
	/**
	 * ready: everything we could find; pending: being looked up now (ask again shortly); limited: the daily or
	 * per-network lookup limit was reached (only profile and organiser data shown); unavailable: lookups are
	 * not configured.
	 */
	status: "ready" | "pending" | "limited" | "unavailable";
	description: { text: string; source: VenueDescriptionSource; attributionUrl?: string } | null;
	capacity?: { seated?: number; standing?: number; total?: number; source: "profile" | "osm" };
	pricePerHead?: { minPence: number | null; maxPence: number | null; source: "profile" | "organisers"; reports?: number };
	facts: VenueFact[];
	/** Where the information came from, for attribution ("OpenStreetMap contributors", "Wikipedia"…). */
	sources: Array<{ label: string; url?: string }>;
}

/* ----- Organiser price reports ----- */

/** £1–£1,000 per head. */
export const PRICE_REPORT_MIN_PENCE = 100;
export const PRICE_REPORT_MAX_PENCE = 100_000;
/** One report per venue per party; a party reports on at most this many venues. */
export const MAX_PRICE_REPORTS_PER_PARTY = 20;
/** Organiser prices are shown only once this many organiser accounts have (eligible) reports. */
export const MIN_PRICE_REPORTS_SHOWN = 3;

export interface PartyPriceReportDto {
	venueKey: string;
	pricePerHeadPence: number;
	updatedAt: number;
}

/** "Organisers reported about £30–£45 per head (3 reports, unverified)". */
export function formatOrganiserPrice(price: { minPence: number | null; maxPence: number | null; reports?: number }): string {
	const { minPence, maxPence, reports } = price;
	if (minPence === null || maxPence === null) return "";
	const range = minPence === maxPence ? formatPounds(minPence) : `${formatPounds(minPence)}–${formatPounds(maxPence)}`;
	return `Organisers reported about ${range} per head (${reports ? `${reports} reports, ` : ""}unverified)`;
}
