import type { VenueType } from "../../shared/search-intent.ts";
import { RADIUS_OPTIONS_KM, searchCentreStep } from "../../shared/venue-search.ts";
import { requestJson as requestApiJson } from "../lib/api";
import { sortVenuesBySuitability } from "./venue-utils";
import type { Venue, VenueSearchResponse } from "./types";

export const venueTypeLabels: Record<VenueType, string> = {
	activities: "Activities",
	food: "Food",
	drinks: "Drinks",
};
export const venueTypes: VenueType[] = ["activities", "food", "drinks"];
export const radiusOptions: readonly number[] = RADIUS_OPTIONS_KM;

/** JSON request with the venue finder's original error wording. */
export function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
	return requestApiJson<T>(url, init, {
		unreadableMessage: "The search service returned an unreadable response. Please try again.",
		failureMessage: "The search service is unavailable. Please try again.",
	});
}

export function normalizedResults(data: VenueSearchResponse, groupSize: number): Record<VenueType, Venue[]> {
	return Object.fromEntries(venueTypes.map((type) => {
		const venues = Array.isArray(data.results?.[type])
			? data.results[type]!.filter((venue) => venue.tags?.name &&
				Number.isFinite(venue.lat ?? venue.center?.lat) && Number.isFinite(venue.lon ?? venue.center?.lon))
			: [];
		return [type, sortVenuesBySuitability(venues, groupSize)];
	})) as Record<VenueType, Venue[]>;
}

/** Snaps a map-area search centre to a grid proportional to the radius (see searchCentreStep). */
export function mapSearchCenter(center: { lat: number; lon: number }, radiusKm = 5) {
	const step = searchCentreStep(radiusKm);
	const snap = (value: number) => Number((Math.round(value / step) * step).toFixed(6));
	return { lat: Math.max(-90, Math.min(90, snap(center.lat))), lon: Math.max(-180, Math.min(180, snap(center.lon))) };
}

export function safeWebsiteUrl(value: string): string | undefined {
	try {
		const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}
