/**
 * "Run of the night" itinerary logic shared by the Worker and the client: kinds and limits, wall-clock
 * time maths with midnight rollover, and "build from the vote" proposals. Pure (no DOM, no I/O).
 */

export const ITINERARY_KINDS = ["meet", "activity", "food", "drinks", "travel", "other"] as const;
export type ItineraryKind = typeof ITINERARY_KINDS[number];

export const MAX_ITINERARY_ITEMS = 25;
export const ITINERARY_LIMITS = { title: 80, notes: 300, venueName: 200, venueAddress: 300, venueId: 200 } as const;
/** Used when the party has no start time yet. */
export const DEFAULT_START_TIME = "18:00";
/** Assumed length of an open-ended item when something (a calendar) needs an end. */
export const OPEN_ENDED_MINUTES = 120;

const DAY = 1440;

export const kindLabels: Record<ItineraryKind, string> = {
	meet: "Meet up",
	activity: "Activity",
	food: "Food",
	drinks: "Drinks",
	travel: "Travel",
	other: "Other",
};

export const kindEmoji: Record<ItineraryKind, string> = {
	meet: "👋",
	activity: "🎳",
	food: "🍽️",
	drinks: "🥂",
	travel: "🚶",
	other: "✨",
};

export function isItineraryKind(value: unknown): value is ItineraryKind {
	return typeof value === "string" && (ITINERARY_KINDS as readonly string[]).includes(value);
}

/** Editable fields of an itinerary item (API body shape). */
export interface ItineraryItemInput {
	startTime: string;
	endTime: string | null;
	title: string;
	notes: string | null;
	venueName: string | null;
	venueAddress: string | null;
	lat: number | null;
	lon: number | null;
	venueId: string | null;
	kind: ItineraryKind;
}

/** An item as returned by the API. */
export interface ItineraryItem extends ItineraryItemInput {
	id: string;
	position: number;
	createdAt: number;
}

/** A 24-hour `HH:MM` time. */
export function isTime(value: unknown): value is string {
	return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

/** "19:30" → 1170. */
export function timeToMinutes(time: string): number {
	const [hours, minutes] = time.split(":").map(Number);
	return hours * 60 + minutes;
}

/** Minutes (any integer, may exceed a day) → wall-clock "HH:MM". */
export function minutesToTime(minutes: number): string {
	const wrapped = ((Math.round(minutes) % DAY) + DAY) % DAY;
	return `${String(Math.floor(wrapped / 60)).padStart(2, "0")}:${String(wrapped % 60).padStart(2, "0")}`;
}

/** Length of start → end in minutes; an end at or before the start means the next day (23:00 → 01:30 = 150). */
export function durationMinutes(start: string, end: string): number {
	const difference = timeToMinutes(end) - timeToMinutes(start);
	return difference > 0 ? difference : difference + DAY;
}

/** "2h", "45 min", "1h 30m". */
export function formatDuration(minutes: number): string {
	if (minutes < 60) return `${minutes} min`;
	const hours = Math.floor(minutes / 60);
	const rest = minutes % 60;
	return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export interface ScheduledItem<T> {
	item: T;
	/** Minutes from midnight at the start of the party date (≥ 1440 after midnight). */
	startOffset: number;
	/** Absolute end in the same frame, or null when open-ended. Always after `startOffset`. */
	endOffset: number | null;
	/** 0 on the party date, 1 after midnight. */
	dayOffset: number;
	/** True when this item starts earlier than the one before it (same evening, listed out of order). */
	outOfOrder: boolean;
}

/**
 * Places items (in list order) on one timeline. Each start is read as whichever is nearer to the
 * previous start (for the first item: the party's start time, if known) — later the same day, or after
 * midnight. So 23:00 then 00:30 rolls into the next day, a party starting 19:00 whose first item is at
 * 01:00 puts that item after midnight, and 20:00 then 19:45 stays on the same evening (flagged `outOfOrder`).
 */
export function scheduleItems<T extends { startTime: string; endTime: string | null }>(
	items: readonly T[],
	partyStartTime: string | null = null,
): ScheduledItem<T>[] {
	const scheduled: ScheduledItem<T>[] = [];
	let previous: number | undefined = partyStartTime && isTime(partyStartTime) ? timeToMinutes(partyStartTime) : undefined;
	for (const [index, item] of items.entries()) {
		const timeOfDay = timeToMinutes(item.startTime);
		let startOffset = timeOfDay;
		if (previous !== undefined) {
			const previousDay = Math.floor(previous / DAY);
			startOffset = previousDay * DAY + timeOfDay;
			const forwardGap = startOffset - previous;
			// Going "backwards" by more than 12 hours is really going forwards past midnight.
			if (forwardGap < 0 && forwardGap + DAY <= DAY / 2) startOffset += DAY;
		}
		const endOffset = item.endTime === null ? null : startOffset + durationMinutes(item.startTime, item.endTime);
		scheduled.push({
			item,
			startOffset,
			endOffset,
			dayOffset: Math.floor(startOffset / DAY),
			outOfOrder: index > 0 && previous !== undefined && startOffset < previous,
		});
		previous = startOffset;
	}
	return scheduled;
}

/** End used for calendars: the item's own end, else the next later start, else start + 2 hours. */
export function effectiveEndOffset<T>(scheduled: readonly ScheduledItem<T>[], index: number): number {
	const current = scheduled[index];
	if (current.endOffset !== null) return current.endOffset;
	const next = scheduled[index + 1];
	if (next && next.startOffset > current.startOffset) return next.startOffset;
	return current.startOffset + OPEN_ENDED_MINUTES;
}

/**
 * The whole evening as offsets from midnight on the party date. Without items it is "all evening":
 * from the start time (default 18:00) to midnight, or at least three hours.
 */
export function eveningSpan(startTime: string | null, items: readonly { startTime: string; endTime: string | null }[]): { start: number; end: number } {
	const partyStart = startTime && isTime(startTime) ? timeToMinutes(startTime) : undefined;
	if (items.length === 0) {
		const start = partyStart ?? timeToMinutes(DEFAULT_START_TIME);
		return { start, end: Math.max(DAY, start + 180) };
	}
	const scheduled = scheduleItems(items, startTime);
	const start = Math.min(partyStart ?? Infinity, ...scheduled.map((entry) => entry.startOffset));
	const end = Math.max(start + 60, ...scheduled.map((_, index) => effectiveEndOffset(scheduled, index)));
	return { start, end };
}

/** "Venue, address" (either part may be missing). */
export function itemLocation(item: Pick<ItineraryItemInput, "venueName" | "venueAddress">): string {
	return [item.venueName, item.venueAddress].filter((part): part is string => Boolean(part)).join(", ");
}

/** OpenStreetMap walking directions between two points. */
export function osmWalkingDirectionsUrl(from: { lat: number; lon: number }, to: { lat: number; lon: number }): string {
	const point = ({ lat, lon }: { lat: number; lon: number }) => `${Number(lat.toFixed(6))},${Number(lon.toFixed(6))}`;
	return `https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=${encodeURIComponent(`${point(from)};${point(to)}`)}`;
}

// ---------------------------------------------------------------------------------------------------
// Build from the vote

export type VoteCategory = "activities" | "food" | "drinks";
export const VOTE_CATEGORY_ORDER: readonly VoteCategory[] = ["activities", "food", "drinks"];

/** The parts of a search-result venue the proposal needs (structural, so client and Worker types fit). */
export interface CandidateVenue {
	id: string;
	lat?: number;
	lon?: number;
	center?: { lat: number; lon: number };
	address?: string;
	tags: {
		name?: string;
		"addr:housenumber"?: string;
		"addr:street"?: string;
		"addr:city"?: string;
		"addr:postcode"?: string;
	};
}

export interface CandidateShortlistEntry {
	venueId: string;
	addedAt: number;
	votes: Record<VoteCategory, number>;
}

export interface VotePick {
	category: VoteCategory;
	venueId: string;
	name: string;
	address: string | null;
	lat: number | null;
	lon: number | null;
	votes: number;
}

function venueAddress(venue: CandidateVenue): string | null {
	const address = venue.address?.trim() || [
		[venue.tags["addr:housenumber"], venue.tags["addr:street"]].filter(Boolean).join(" "),
		venue.tags["addr:city"],
		venue.tags["addr:postcode"],
	].filter(Boolean).join(", ");
	return address ? address.slice(0, ITINERARY_LIMITS.venueAddress) : null;
}

function venueCoordinates(venue: CandidateVenue): { lat: number; lon: number } | null {
	const lat = typeof venue.lat === "number" ? venue.lat : venue.center?.lat;
	const lon = typeof venue.lon === "number" ? venue.lon : venue.center?.lon;
	if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon) ||
		lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
	return { lat, lon };
}

/**
 * The top-voted shortlisted venue in each of the search's categories (activities → food → drinks).
 * Ties go to the venue shortlisted first. Categories with nothing shortlisted are skipped.
 */
export function pickTopVoted(
	snapshot: { types: readonly VoteCategory[]; results: Record<VoteCategory, readonly CandidateVenue[]> },
	shortlist: readonly CandidateShortlistEntry[],
): VotePick[] {
	return VOTE_CATEGORY_ORDER.filter((category) => snapshot.types.includes(category)).flatMap((category): VotePick[] => {
		const venues = snapshot.results[category] ?? [];
		const best = shortlist
			.filter((entry) => venues.some((venue) => venue.id === entry.venueId))
			.sort((first, second) => (second.votes[category] ?? 0) - (first.votes[category] ?? 0) || first.addedAt - second.addedAt)[0];
		const venue = best && venues.find((candidate) => candidate.id === best.venueId);
		if (!venue) return [];
		const coordinates = venueCoordinates(venue);
		return [{
			category,
			venueId: venue.id.slice(0, ITINERARY_LIMITS.venueId),
			name: (venue.tags.name?.trim() || "Unnamed venue").slice(0, ITINERARY_LIMITS.venueName),
			address: venueAddress(venue),
			lat: coordinates?.lat ?? null,
			lon: coordinates?.lon ?? null,
			votes: best.votes[category] ?? 0,
		}];
	});
}

const proposalPlan: Record<VoteCategory, { kind: ItineraryKind; minutes: number | null; title: (name: string) => string }> = {
	activities: { kind: "activity", minutes: 120, title: (name) => `Kick off at ${name}` },
	food: { kind: "food", minutes: 120, title: (name) => `Dinner at ${name}` },
	drinks: { kind: "drinks", minutes: null, title: (name) => `Drinks at ${name}` },
};

function clip(text: string, max: number): string {
	const characters = [...text];
	return characters.length <= max ? text : `${characters.slice(0, max - 1).join("").trimEnd()}…`;
}

/**
 * Turns picks into back-to-back items from `startTime`: activity 2h, food 2h, drinks open-ended.
 * Any open-ended item that is followed by another is given an end at the next start.
 */
export function proposeFromPicks(picks: readonly VotePick[], startTime: string | null): ItineraryItemInput[] {
	let cursor = timeToMinutes(startTime && isTime(startTime) ? startTime : DEFAULT_START_TIME);
	return picks.map((pick, index) => {
		const plan = proposalPlan[pick.category];
		const last = index === picks.length - 1;
		const minutes = plan.minutes ?? (last ? null : OPEN_ENDED_MINUTES);
		const start = cursor;
		if (minutes !== null) cursor += minutes;
		return {
			startTime: minutesToTime(start),
			endTime: minutes === null ? null : minutesToTime(start + minutes),
			title: clip(plan.title(pick.name), ITINERARY_LIMITS.title),
			notes: null,
			venueName: pick.name,
			venueAddress: pick.address,
			lat: pick.lat,
			lon: pick.lon,
			venueId: pick.venueId,
			kind: plan.kind,
		};
	});
}
