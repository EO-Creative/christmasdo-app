/**
 * Trusted map data for one place, from Geoapify Place Details. Venue claims never trust the client's
 * copy of a search result (its name, website…): the server re-reads the place by its place_id and
 * checks that it really is the claimed source key. Enrichment can reuse {@link fetchPlaceDetails}.
 */
import { categoriesByType, venueTypes as allVenueTypes } from "./geoapify.ts";
import { websiteRegistrableDomain } from "../../shared/venue-domain.ts";
import { isGeoapifyPlaceId, venueSourceKey } from "../../shared/venue-key.ts";
import { venueCategoryOptions } from "../../shared/venue-profile.ts";
import type { VenueType } from "../../shared/search-intent.ts";
import { isRecord } from "./validation.ts";

export interface PlaceDetails {
	placeId: string;
	sourceKey: string;
	name: string;
	lat: number;
	lon: number;
	address: string | null;
	website: string | null;
	phone: string | null;
	categories: string[];
}

const text = (value: unknown, max: number): string | null =>
	typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;

/** Parses a Place Details (or Places) feature's properties. */
export function placeDetailsFromProperties(properties: unknown, placeId: string): PlaceDetails | undefined {
	if (!isRecord(properties)) return undefined;
	const raw = isRecord(properties.datasource) && isRecord(properties.datasource.raw) ? properties.datasource.raw : {};
	const sourceKey = venueSourceKey(typeof properties.place_id === "string" ? properties.place_id : placeId, raw);
	const name = text(properties.name, 120) ?? text(raw.name, 120);
	const lat = Number(properties.lat);
	const lon = Number(properties.lon);
	if (!sourceKey || !name || !Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) return undefined;
	const contact = isRecord(properties.contact) ? properties.contact : {};
	const address = [properties.address_line1, properties.address_line2].map((part) => text(part, 150)).filter(Boolean).join(", ");
	return {
		placeId,
		sourceKey,
		name,
		lat,
		lon,
		address: address ? address.slice(0, 300) : null,
		website: text(contact.website ?? properties.website ?? raw.website ?? raw["contact:website"], 300),
		phone: text(contact.phone ?? properties.phone ?? raw.phone ?? raw["contact:phone"], 40),
		categories: Array.isArray(properties.categories)
			? properties.categories.filter((item): item is string => typeof item === "string").slice(0, 50)
			: [],
	};
}

/**
 * The raw Place Details properties (OSM tags under `datasource.raw`) for a Geoapify place_id. Undefined
 * when the place doesn't exist or the response is unusable; throws on network/provider failure.
 */
export async function fetchPlaceProperties(apiKey: string, placeId: string, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
	if (!isGeoapifyPlaceId(placeId)) return undefined;
	const params = new URLSearchParams({ id: placeId, features: "details", lang: "en", apiKey });
	const timeout = AbortSignal.timeout(10000);
	const response = await fetch(`https://api.geoapify.com/v2/place-details?${params}`, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
	if (response.status === 404 || response.status === 400) return undefined;
	if (!response.ok) throw new Error("Place details unavailable");
	const data: unknown = await response.json();
	if (!isRecord(data) || !Array.isArray(data.features)) return undefined;
	const feature = data.features.find((item) => isRecord(item) && isRecord(item.properties) && item.properties.feature_type === "details")
		?? data.features[0];
	return isRecord(feature) && isRecord(feature.properties) ? feature.properties : undefined;
}

/**
 * Fetches a place by its Geoapify place_id. Returns undefined when the place doesn't exist or the
 * response is unusable; throws on network/provider failure.
 */
export async function fetchPlaceDetails(apiKey: string, placeId: string): Promise<PlaceDetails | undefined> {
	const properties = await fetchPlaceProperties(apiKey, placeId);
	return properties ? placeDetailsFromProperties(properties, placeId) : undefined;
}

/** How far around a claimed place to look for other venues using the same website domain. */
export const SHARED_DOMAIN_RADIUS_M = 5000;

/**
 * True when another map place near `details` (any venue category, within {@link SHARED_DOMAIN_RADIUS_M})
 * has a website at `domain` — a chain or group site, which proves nothing about one venue. Throws on
 * provider failure (callers fail closed).
 */
export async function nearbyPlaceSharesDomain(apiKey: string, details: PlaceDetails, domain: string): Promise<boolean> {
	const params = new URLSearchParams({
		apiKey,
		categories: [...new Set(Object.values(categoriesByType).flat().map((category) => category.split(".").slice(0, 2).join(".")))].join(","),
		filter: `circle:${details.lon},${details.lat},${SHARED_DOMAIN_RADIUS_M}`,
		limit: "200",
		lang: "en",
	});
	const response = await fetch(`https://api.geoapify.com/v2/places?${params}`, { signal: AbortSignal.timeout(10000) });
	if (!response.ok) throw new Error("Places unavailable");
	const data: unknown = await response.json();
	if (!isRecord(data) || !Array.isArray(data.features)) throw new Error("Places invalid");
	return data.features.some((feature) => {
		const place = placeDetailsFromProperties(isRecord(feature) ? feature.properties : undefined, "");
		return place !== undefined && place.sourceKey !== details.sourceKey && websiteRegistrableDomain(place.website) === domain;
	});
}

/** The venue type and category a map place most likely has (defaults: drinks / pub). */
export function guessVenueCategory(categories: string[]): { venueType: VenueType; category: string } {
	for (const venueType of allVenueTypes) {
		for (const option of venueCategoryOptions[venueType]) {
			if (option.key !== "entertainment" && categories.some((category) => category === option.key || category.startsWith(`${option.key}.`))) {
				return { venueType, category: option.key };
			}
		}
	}
	if (categories.some((category) => category.startsWith("entertainment"))) return { venueType: "activities", category: "entertainment" };
	if (categories.some((category) => category.startsWith("catering"))) return { venueType: "food", category: "catering.restaurant" };
	return { venueType: "drinks", category: "catering.pub" };
}
