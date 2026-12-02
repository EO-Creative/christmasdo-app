/** Walking legs between itinerary stops (straight-line estimate, like the venue finder). */
import { osmWalkingDirectionsUrl } from "../../shared/itinerary.ts";
import { distanceMeters } from "../venues/map-utils.ts";

export interface WalkingLeg {
	meters: number;
	minutes: number;
	directionsUrl: string;
}

interface Located {
	lat: number | null;
	lon: number | null;
}

/** "650 m" / "1.4 km". */
export function formatDistance(meters: number): string {
	return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(1)} km`;
}

/** Straight line × 1.3 for real streets, at 80 m/min (about 5 km/h); at least a minute. */
export function estimateWalkMinutes(meters: number): number {
	return Math.max(1, Math.round(meters * 1.3 / 80));
}

/** The leg between two stops, or undefined when either has no coordinates. */
export function walkingLeg(from: Located, to: Located): WalkingLeg | undefined {
	if (from.lat === null || from.lon === null || to.lat === null || to.lon === null) return undefined;
	const start = { lat: from.lat, lon: from.lon };
	const end = { lat: to.lat, lon: to.lon };
	const meters = distanceMeters(start, end);
	if (meters === undefined) return undefined;
	return { meters, minutes: estimateWalkMinutes(meters), directionsUrl: osmWalkingDirectionsUrl(start, end) };
}

/** "650 m in a straight line · roughly 9 min walk" — same wording as the venue finder. */
export function describeLeg(leg: WalkingLeg): string {
	if (leg.meters < 30) return "Same spot, or right next door";
	return `${formatDistance(leg.meters)} in a straight line · roughly ${leg.minutes} min walk`;
}
