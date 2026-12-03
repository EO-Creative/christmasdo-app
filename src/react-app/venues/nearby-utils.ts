/** "Search near a venue" (anchor search): pure helpers shared by the venue finder and the party tab. */
import type { ItineraryItem } from "../../shared/itinerary.ts";
import type { VenueType } from "../../shared/search-intent.ts";
import { ANCHOR_LIMITS, cleanAnchorText, formatRadius, type SearchAnchor } from "../../shared/venue-search.ts";
import { distanceMeters, getVenueCoordinates, type MapCoordinates, type MapVenue } from "./map-utils.ts";

const allVenueTypes: VenueType[] = ["activities", "food", "drinks"];

/** A place offered as a search centre outside the results, e.g. a stop on the party's itinerary. */
export interface AnchorOption {
	id: string;
	/** Shown in the picker, e.g. "19:30 · The Crown". */
	label: string;
	anchor: SearchAnchor;
	/** The kind of place, so the search can default to the other venue types. */
	type?: VenueType;
}

const venueTypeByKind: Partial<Record<ItineraryItem["kind"], VenueType>> = { food: "food", drinks: "drinks", activity: "activities" };

/** Itinerary stops that have coordinates, as places to search near. */
export function itineraryAnchorOptions(items: ItineraryItem[]): AnchorOption[] {
	return items.flatMap((item) => {
		if (typeof item.lat !== "number" || typeof item.lon !== "number") return [];
		const name = cleanAnchorText(item.venueName ?? item.title).slice(0, ANCHOR_LIMITS.name).trim();
		if (!name) return [];
		const venueId = item.venueId && item.venueId.trim() && item.venueId.length <= ANCHOR_LIMITS.venueId &&
			cleanAnchorText(item.venueId) === item.venueId ? item.venueId : undefined;
		return [{
			id: item.id,
			label: `${item.startTime} · ${name}`,
			anchor: { name, ...(venueId ? { venueId } : {}), lat: item.lat, lon: item.lon },
			type: venueTypeByKind[item.kind],
		}];
	});
}

/** The anchor for a venue result, or undefined when it has no usable name or coordinates. */
export function anchorFromVenue(venue: MapVenue): SearchAnchor | undefined {
	const coordinates = getVenueCoordinates(venue);
	// Provider names can contain control characters (e.g. newlines) that the server rightly rejects.
	const name = cleanAnchorText(venue.tags.name ?? "").slice(0, ANCHOR_LIMITS.name).trim();
	if (!coordinates || !name) return undefined;
	const venueId = venue.id && venue.id.trim() && venue.id.length <= ANCHOR_LIMITS.venueId && cleanAnchorText(venue.id) === venue.id
		? venue.id : undefined;
	return { name, ...(venueId ? { venueId } : {}), lat: coordinates.lat, lon: coordinates.lon };
}

/** The venue types to search around an anchor: every type except the anchor's own. */
export function typesAround(ownType: VenueType | undefined, fallback: VenueType[]): VenueType[] {
	if (ownType) return allVenueTypes.filter((type) => type !== ownType);
	return fallback.length ? [...fallback] : [...allVenueTypes];
}

/** "350 m" or "1.2 km". */
export function formatDistance(meters: number): string {
	const rounded = Math.round(meters / 10) * 10;
	return rounded < 1000 ? `${Math.max(10, rounded)} m` : `${(meters / 1000).toFixed(1)} km`;
}

/** How far (as a share of the radius) the map centre must move before "search this area" runs again. */
export const MAP_RESEARCH_FRACTION = 0.25;

/**
 * Whether the visible map centre has moved far enough from the last searched centre to search again
 * (and drop any anchor). Independent of the grid the search centre is snapped to.
 */
export function shouldSearchMapArea(previous: MapCoordinates | undefined, next: MapCoordinates, radiusKm: number): boolean {
	if (!previous) return true;
	const moved = distanceMeters(previous, next);
	return moved === undefined || moved > radiusKm * 1000 * MAP_RESEARCH_FRACTION;
}

/** "Within 1 km of The Crown". */
export function anchorContext(anchor: SearchAnchor, radiusKm: number): string {
	return `Within ${formatRadius(radiusKm)} of ${anchor.name}`;
}
