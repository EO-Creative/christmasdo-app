/** Geoapify request helpers and place normalisation used by the location and venue routes. */
import type { SearchIntent, VenueType } from "../../shared/search-intent.ts";
import { venueSourceKey } from "../../shared/venue-key.ts";
import type { WorkerBindings } from "../types.ts";
import { isRecord } from "./validation.ts";

export const venueTypes: VenueType[] = ["activities", "food", "drinks"];
export const categoriesByType: Record<VenueType, string[]> = {
	activities: [
		"entertainment.activity_park",
		"entertainment.amusement_arcade",
		"entertainment.bowling_alley",
		"entertainment.cinema",
		"entertainment.culture.theatre",
		"entertainment.escape_game",
		"entertainment.miniature_golf",
	],
	food: ["catering.restaurant"],
	drinks: ["catering.bar", "catering.biergarten", "catering.pub", "adult.nightclub"],
};
export const filteredFoodCategories = ["catering.cafe", "catering.fast_food", "catering.food_court"];
export const unsuitableVenueName = /\b(?:costa(?:\s+(?:coffee|express))?|starbucks|caff[eè]?\s*nero|nero|pret(?:\s+a)?\s+manger|greggs|tim\s+hortons|mcdonald[’']?s|burger\s+king|kfc|subway|taco\s+bell|pizza\s+hut|domino[’']?s|papa\s+john[’']s)\b/i;

export function requestedCategories(type: VenueType, intent: SearchIntent): string[] {
	if (type === "activities" && (intent.activityCategories.length > 0 || intent.socialGames)) return intent.activityCategories;
	if (type === "food" && intent.cuisineCategories.length > 0) return intent.cuisineCategories;
	if (type === "drinks" && intent.drinkCategories?.length) return intent.drinkCategories;
	return categoriesByType[type];
}

export interface GeoapifyLocation {
	place_id?: unknown;
	name?: unknown;
	formatted?: unknown;
	lat?: unknown;
	lon?: unknown;
	city?: unknown;
	address_line1?: unknown;
}

export interface GeoapifyPlace extends GeoapifyLocation {
	categories?: unknown;
	distance?: unknown;
	address_line1?: unknown;
	address_line2?: unknown;
	street?: unknown;
	housenumber?: unknown;
	city?: unknown;
	postcode?: unknown;
	website?: unknown;
	phone?: unknown;
	contact?: { website?: unknown; phone?: unknown };
	datasource?: { raw?: Record<string, unknown> };
}

export function geoapifyKey(bindings: WorkerBindings): string | undefined {
	return bindings.GEOAPIFY_API_KEY?.trim() || undefined;
}

export function locationResult(value: unknown) {
	if (!value || typeof value !== "object") return undefined;
	const place = value as GeoapifyLocation;
	const lat = Number(place.lat);
	const lon = Number(place.lon);
	const label = [place.formatted, place.name].find((item) => typeof item === "string" && item.trim());
	if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180 || !label) {
		return undefined;
	}
	return {
		id: typeof place.place_id === "string" ? place.place_id : `${lat},${lon}`,
		label: String(label),
		lat,
		lon,
	};
}

export function primaryLocationName(value: unknown): string {
	if (!isRecord(value)) return "";
	const primary = [value.address_line1, value.name, typeof value.formatted === "string" ? value.formatted.split(",")[0] : undefined, value.city]
		.find((part) => typeof part === "string" && part.trim());
	return typeof primary === "string" ? primary.trim().toLocaleLowerCase() : "";
}

export function distanceBetween(latitude: number, longitude: number, targetLatitude: number, targetLongitude: number): number {
	const radians = Math.PI / 180;
	const latitudeDelta = (targetLatitude - latitude) * radians;
	const longitudeDelta = (targetLongitude - longitude) * radians;
	const haversine = Math.sin(latitudeDelta / 2) ** 2 +
		Math.cos(latitude * radians) * Math.cos(targetLatitude * radians) * Math.sin(longitudeDelta / 2) ** 2;
	return 6371000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

export function venueResult(value: unknown, requestedCategories: string[], latitude: number, longitude: number) {
	if (!value || typeof value !== "object") return undefined;
	const place = value as GeoapifyPlace;
	const lat = Number(place.lat);
	const lon = Number(place.lon);
	const name = typeof place.name === "string" ? place.name.trim() : "";
	if (!name || !Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lon) || lon < -180 || lon > 180) {
		return undefined;
	}

	const categories = Array.isArray(place.categories)
		? place.categories.filter((category): category is string => typeof category === "string")
		: [];
	if (!categories.some((candidate) => requestedCategories.some((requested) =>
		candidate === requested || candidate.startsWith(`${requested}.`),
	))) return undefined;
	const category = categories.find((candidate) => requestedCategories.includes(candidate)) ??
		categories.find((candidate) => requestedCategories.some((requested) => candidate.startsWith(`${requested}.`))) ??
		categories[0] ?? "venue";
	const categoryName = category.split(".").at(-1) || "venue";
	const raw = place.datasource?.raw ?? {};
	const website = place.contact?.website ?? place.website ?? raw.website;
	const phone = place.contact?.phone ?? place.phone ?? raw.phone;
	const capacity = raw.capacity;
	const price = raw["price:range"] ?? raw["charge"];

	return {
		id: typeof place.place_id === "string" ? place.place_id : `${lat},${lon}`,
		/** Stable map identity (src/shared/venue-key.ts); joins venue business profiles. */
		sourceKey: venueSourceKey(place.place_id, raw),
		type: "node" as const,
		lat,
		lon,
		distance: typeof place.distance === "number" && Number.isFinite(place.distance)
			? place.distance
			: distanceBetween(latitude, longitude, lat, lon),
		address: [place.address_line1, place.address_line2].filter((part) => typeof part === "string" && part.trim()).join(", "),
		category: categoryName.replace(/_/g, " "),
		tags: {
			name,
			amenity: category.startsWith("catering.") || category.startsWith("adult.") ? categoryName : undefined,
			leisure: category.startsWith("entertainment.") ? categoryName : undefined,
			"addr:street": typeof place.street === "string" ? place.street : undefined,
			"addr:housenumber": typeof place.housenumber === "string" ? place.housenumber : undefined,
			"addr:city": typeof place.city === "string" ? place.city : undefined,
			"addr:postcode": typeof place.postcode === "string" ? place.postcode : undefined,
			website: typeof website === "string" ? website : undefined,
			phone: typeof phone === "string" ? phone : undefined,
			capacity: typeof capacity === "string" || typeof capacity === "number" ? String(capacity) : undefined,
			price: typeof price === "string" && price.trim() ? price.trim().slice(0, 200) : undefined,
		},
	};
}

export function parseNumericCapacity(value: unknown): number | undefined {
	if (typeof value !== "string" && typeof value !== "number") return undefined;
	const text = String(value).trim();
	if (!/^\d+$/.test(text)) return undefined;
	const capacity = Number(text);
	return Number.isSafeInteger(capacity) && capacity > 0 ? capacity : undefined;
}

export function isUnsuitableVenue(value: unknown, requestedCategories: string[], groupSize: number, capacity?: string): boolean {
	const numericCapacity = parseNumericCapacity(capacity);
	if (numericCapacity !== undefined && numericCapacity < groupSize) return true;
	if (!value || typeof value !== "object") return true;

	const place = value as GeoapifyPlace;
	const categories = Array.isArray(place.categories)
		? place.categories.filter((category): category is string => typeof category === "string")
		: [];
	const hasSelectedAlternative = categories.some((category) =>
		requestedCategories.some((requested) => requested !== "catering.restaurant" &&
			(category === requested || category.startsWith(`${requested}.`))),
	);
	if (hasSelectedAlternative) return false;

	return categories.some((category) => filteredFoodCategories.some((filtered) =>
		category === filtered || category.startsWith(`${filtered}.`),
	)) || (typeof place.name === "string" && unsuitableVenueName.test(place.name));
}

export function hasSocialGamesEvidence(value: unknown): boolean {
	if (!isRecord(value)) return false;
	const place = value as GeoapifyPlace;
	const name = typeof place.name === "string" ? place.name : "";
	if (/\bflight\s*club\b/i.test(name)) return true;

	const categories = Array.isArray(place.categories)
		? place.categories.filter((category): category is string => typeof category === "string")
		: [];
	const raw = place.datasource?.raw ?? {};
	if (Object.entries(raw).some(([key, item]) =>
		/^(?:game|sport):(darts|billiards|snooker|pool|table_tennis|shuffleboard)$/i.test(key) &&
		(typeof item === "string" && /^(?:yes|designated)$/i.test(item.trim()) || item === true),
	)) return true;
	const gameTags = ["sport", "game", "games", "leisure", "description", "description:en", "name:en", "brand"]
		.map((key) => raw[key])
		.filter((item): item is string => typeof item === "string");
	const evidence = [...categories, name, ...gameTags].join(" ");
	return /\b(?:darts?|dartboards?|billiards?|snooker|pool\s+tables?|table[ _]tennis|ping[ -]?pong|shuffleboard|bowling|arcades?)\b/i.test(evidence);
}

export type NormalizedVenue = NonNullable<ReturnType<typeof venueResult>>;

export function sortVenueCandidates(first: NormalizedVenue, second: NormalizedVenue): number {
	const firstCapacity = parseNumericCapacity(first.tags.capacity);
	const secondCapacity = parseNumericCapacity(second.tags.capacity);
	if (firstCapacity !== undefined && secondCapacity === undefined) return -1;
	if (firstCapacity === undefined && secondCapacity !== undefined) return 1;
	if (first.distance < second.distance) return -1;
	if (first.distance > second.distance) return 1;
	return (first.tags.name || "").localeCompare(second.tags.name || "");
}
