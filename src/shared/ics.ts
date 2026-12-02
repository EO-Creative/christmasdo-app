/**
 * iCalendar (RFC 5545) generation for a party and its itinerary, plus a Google Calendar template link.
 * Pure: the caller passes `now` and the party URL. Times are FLOATING local times (no TZID, no "Z"):
 * a Christmas do happens at 19:00 wherever it is, so calendars show it at 19:00 local time.
 */
import {
	effectiveEndOffset, eveningSpan, itemLocation, kindLabels, scheduleItems, type ItineraryItem,
} from "./itinerary.ts";

const CRLF = "\r\n";
const MAX_LINE_OCTETS = 75;

/** A local date-time: a calendar date plus minutes from its midnight (may exceed 1440 = following days). */
export interface LocalDateTime {
	date: string;
	minutes: number;
}

export interface IcsEvent {
	uid: string;
	start: LocalDateTime;
	end: LocalDateTime;
	summary: string;
	description?: string;
	location?: string;
	geo?: { lat: number; lon: number };
	url?: string;
	categories?: string;
}

export interface IcsCalendar {
	name: string;
	description?: string;
	events: readonly IcsEvent[];
	/** DTSTAMP for every event. */
	now: Date;
}

/** Escapes a TEXT value: backslash, semicolon, comma and line breaks (RFC 5545 §3.3.11). */
export function escapeText(value: string): string {
	return value
		.replace(/\\/g, "\\\\")
		.replace(/;/g, "\\;")
		.replace(/,/g, "\\,")
		.replace(/\r\n|\r|\n/g, "\\n");
}

const encoder = new TextEncoder();

/**
 * Folds one content line so no physical line exceeds 75 octets (excluding CRLF). Continuation lines
 * begin with a single space, which counts towards their 75. Never splits a UTF-8 character.
 */
export function foldLine(line: string): string {
	if (encoder.encode(line).length <= MAX_LINE_OCTETS) return line;
	const parts: string[] = [];
	let current = "";
	let octets = 0;
	let limit = MAX_LINE_OCTETS;
	for (const character of line) {
		const size = encoder.encode(character).length;
		if (octets + size > limit) {
			parts.push(current);
			current = "";
			octets = 0;
			limit = MAX_LINE_OCTETS - 1;
		}
		current += character;
		octets += size;
	}
	parts.push(current);
	return parts.join(`${CRLF} `);
}

/** `YYYY-MM-DD` + n days. */
export function addDays(date: string, days: number): string {
	const [year, month, day] = date.split("-").map(Number);
	const shifted = new Date(Date.UTC(year, month - 1, day + days));
	return shifted.toISOString().slice(0, 10);
}

/** Floating local form `YYYYMMDDTHHMMSS`, rolling minutes past midnight into the following day(s). */
export function formatLocalDateTime({ date, minutes }: LocalDateTime): string {
	const dayShift = Math.floor(minutes / 1440);
	const inDay = minutes - dayShift * 1440;
	const day = addDays(date, dayShift).replace(/-/g, "");
	return `${day}T${String(Math.floor(inDay / 60)).padStart(2, "0")}${String(inDay % 60).padStart(2, "0")}00`;
}

/** UTC form `YYYYMMDDTHHMMSSZ` (for DTSTAMP). */
export function formatUtcStamp(date: Date): string {
	return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function geoValue({ lat, lon }: { lat: number; lon: number }): string {
	return `${lat.toFixed(6)};${lon.toFixed(6)}`;
}

/** Serialises a VCALENDAR with CRLF line endings and folded lines. */
export function buildIcs(calendar: IcsCalendar): string {
	const lines: string[] = [
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"PRODID:-//Christmas Do//Run of the night//EN",
		"CALSCALE:GREGORIAN",
		"METHOD:PUBLISH",
		`X-WR-CALNAME:${escapeText(calendar.name)}`,
		...(calendar.description ? [`X-WR-CALDESC:${escapeText(calendar.description)}`] : []),
		"REFRESH-INTERVAL;VALUE=DURATION:PT1H",
		"X-PUBLISHED-TTL:PT1H",
	];
	const stamp = formatUtcStamp(calendar.now);
	for (const event of calendar.events) {
		lines.push(
			"BEGIN:VEVENT",
			`UID:${event.uid}`,
			`DTSTAMP:${stamp}`,
			`DTSTART:${formatLocalDateTime(event.start)}`,
			`DTEND:${formatLocalDateTime(event.end)}`,
			`SUMMARY:${escapeText(event.summary)}`,
		);
		if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
		if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
		if (event.geo) lines.push(`GEO:${geoValue(event.geo)}`);
		if (event.url) lines.push(`URL:${event.url}`);
		if (event.categories) lines.push(`CATEGORIES:${escapeText(event.categories)}`);
		lines.push("TRANSP:OPAQUE", "END:VEVENT");
	}
	lines.push("END:VCALENDAR");
	return lines.map(foldLine).join(CRLF) + CRLF;
}

/** The party fields the calendar needs (a subset of the party DTO). */
export interface CalendarParty {
	id: string;
	name: string;
	eventDate: string;
	startTime: string | null;
	areaLabel: string | null;
	areaLat: number | null;
	areaLon: number | null;
	notes: string | null;
}

type CalendarItem = Pick<ItineraryItem, "id" | "startTime" | "endTime" | "title" | "notes" | "venueName" | "venueAddress" | "lat" | "lon" | "kind">;

/** One-line-per-item summary used in the party event's description. */
export function itinerarySummary(items: readonly CalendarItem[]): string {
	return items.map((item) => {
		const time = item.endTime ? `${item.startTime}–${item.endTime}` : `${item.startTime}`;
		const where = item.venueName && !item.title.includes(item.venueName) ? ` (${item.venueName})` : "";
		return `${time} ${item.title}${where}`;
	}).join("\n");
}

function partyDescription(party: CalendarParty, items: readonly CalendarItem[], partyUrl: string): string {
	return [
		party.notes,
		items.length ? `Run of the night:\n${itinerarySummary(items)}` : null,
		`Party page: ${partyUrl}`,
	].filter(Boolean).join("\n\n");
}

/** Cuts `text` to `max` characters, keeping `tail` (the party link) at the end when it has to cut. */
function capText(text: string, max: number, tail: string): string {
	const characters = [...text];
	if (characters.length <= max) return text;
	const room = Math.max(0, max - [...tail].length - 3);
	return `${characters.slice(0, room).join("").trimEnd()}…\n\n${tail}`;
}

/** The party (whole evening) plus one event per itinerary item, as an .ics document. */
export function buildPartyCalendar({ party, items, partyUrl, now }: {
	party: CalendarParty;
	items: readonly CalendarItem[];
	partyUrl: string;
	now: Date;
}): string {
	const span = eveningSpan(party.startTime, items);
	const partyEvent: IcsEvent = {
		uid: `party-${party.id}@christmasdo.app`,
		start: { date: party.eventDate, minutes: span.start },
		end: { date: party.eventDate, minutes: span.end },
		summary: party.name,
		description: partyDescription(party, items, partyUrl),
		...(party.areaLabel ? { location: party.areaLabel } : {}),
		...(party.areaLat !== null && party.areaLon !== null ? { geo: { lat: party.areaLat, lon: party.areaLon } } : {}),
		url: partyUrl,
		categories: "Christmas party",
	};
	const scheduled = scheduleItems(items, party.startTime);
	const itemEvents = scheduled.map(({ item, startOffset }, index): IcsEvent => {
		const location = itemLocation(item);
		return {
			uid: `${item.id}@christmasdo.app`,
			start: { date: party.eventDate, minutes: startOffset },
			end: { date: party.eventDate, minutes: effectiveEndOffset(scheduled, index) },
			summary: `${item.title} · ${party.name}`,
			description: [
				item.notes,
				item.endTime ? null : "Open-ended: no fixed finish time.",
				`Part of ${party.name}: ${partyUrl}`,
			].filter(Boolean).join("\n\n"),
			...(location ? { location } : {}),
			...(item.lat !== null && item.lon !== null ? { geo: { lat: item.lat, lon: item.lon } } : {}),
			url: partyUrl,
			categories: kindLabels[item.kind],
		};
	});
	return buildIcs({
		name: party.name,
		description: `Christmas Do plan for ${party.name}`,
		events: [partyEvent, ...itemEvents],
		now,
	});
}

/** Google rejects very long template URLs; keep the details comfortably short. */
export const GOOGLE_DETAILS_MAX = 1000;

/**
 * Origin for links we hand out (calendar feeds, party URLs): https://christmasdo.app in production;
 * otherwise the given origin forced to https, except localhost (local development).
 */
export function publicOrigin(href: string): string {
	const url = new URL(href);
	if (url.hostname === "christmasdo.app" || url.hostname.endsWith(".christmasdo.app")) return "https://christmasdo.app";
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	return `${local ? url.protocol : "https:"}//${url.host}`;
}

/** A Google Calendar "create event" link for the whole evening (floating local times). */
export function googleCalendarUrl({ party, items, partyUrl }: {
	party: CalendarParty;
	items: readonly CalendarItem[];
	partyUrl: string;
}): string {
	const span = eveningSpan(party.startTime, items);
	const params = new URLSearchParams({
		action: "TEMPLATE",
		text: party.name,
		dates: `${formatLocalDateTime({ date: party.eventDate, minutes: span.start })}/${formatLocalDateTime({ date: party.eventDate, minutes: span.end })}`,
		details: capText(partyDescription(party, items, partyUrl), GOOGLE_DETAILS_MAX, partyUrl),
	});
	const firstVenue = items.find((item) => itemLocation(item));
	const location = firstVenue ? itemLocation(firstVenue) : party.areaLabel;
	if (location) params.set("location", location.slice(0, 300));
	return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
