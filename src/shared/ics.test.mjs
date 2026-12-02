import assert from "node:assert/strict";
import { test } from "node:test";
import {
	GOOGLE_DETAILS_MAX, addDays, buildIcs, buildPartyCalendar, escapeText, foldLine, formatLocalDateTime, formatUtcStamp,
	googleCalendarUrl, publicOrigin,
} from "./ics.ts";

test("publicOrigin pins production and forces https except on localhost", () => {
	assert.equal(publicOrigin("http://christmasdo.app/p/x"), "https://christmasdo.app");
	assert.equal(publicOrigin("http://other.example.com:8080/x"), "https://other.example.com:8080");
	assert.equal(publicOrigin("http://localhost:5173/x"), "http://localhost:5173");
});

const octets = (text) => new TextEncoder().encode(text).length;

/** Undo RFC 5545 folding. */
const unfold = (text) => text.replace(/\r\n /g, "");

test("escapeText escapes backslash, semicolon, comma and every newline form", () => {
	assert.equal(escapeText("a\\b;c,d\ne\r\nf\rg"), "a\\\\b\\;c\\,d\\ne\\nf\\ng");
	assert.equal(escapeText("plain: text"), "plain: text");
});

test("foldLine keeps lines within 75 octets and never splits multibyte characters", () => {
	assert.equal(foldLine("SUMMARY:short"), "SUMMARY:short");
	const exact = `X:${"a".repeat(73)}`;
	assert.equal(foldLine(exact), exact, "exactly 75 octets is not folded");

	const ascii = `DESCRIPTION:${"x".repeat(200)}`;
	const asciiLines = foldLine(ascii).split("\r\n");
	assert.ok(asciiLines.length > 1);
	assert.equal(octets(asciiLines[0]), 75);
	for (const line of asciiLines.slice(1)) assert.ok(line.startsWith(" ") && octets(line) <= 75);
	assert.equal(unfold(foldLine(ascii)), ascii);

	for (const sample of ["🎄", "é", "€", "日本"]) {
		const line = `SUMMARY:${sample.repeat(60)}`;
		const folded = foldLine(line);
		const lines = folded.split("\r\n");
		for (const physical of lines) {
			assert.ok(octets(physical) <= 75, `${sample}: ${octets(physical)} octets`);
			// Decoding each physical line strictly proves no UTF-8 sequence was cut in half.
			assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(new TextEncoder().encode(physical)));
		}
		assert.equal(unfold(folded), line);
	}
});

test("date helpers roll minutes past midnight into the next day, including month and year ends", () => {
	assert.equal(addDays("2026-12-31", 1), "2027-01-01");
	assert.equal(formatLocalDateTime({ date: "2026-12-18", minutes: 19 * 60 + 30 }), "20261218T193000");
	assert.equal(formatLocalDateTime({ date: "2026-12-31", minutes: 1440 + 90 }), "20270101T013000");
	assert.equal(formatUtcStamp(new Date(Date.UTC(2026, 11, 2, 9, 5, 7, 123))), "20261202T090507Z");
});

test("buildIcs produces CRLF-terminated, folded RFC 5545 output", () => {
	const ics = buildIcs({
		name: "Team, do",
		now: new Date(Date.UTC(2026, 11, 2)),
		events: [{
			uid: "x@christmasdo.app",
			start: { date: "2026-12-18", minutes: 1380 },
			end: { date: "2026-12-18", minutes: 1530 },
			summary: "Drinks; then more, maybe",
			description: "Line one\nLine two",
			location: "The Pub, 1 High St",
			geo: { lat: 53.8, lon: -1.55 },
			url: "https://christmasdo.app/p/abc",
		}],
	});
	assert.ok(ics.endsWith("\r\n"));
	assert.ok(!/[^\r]\n/.test(ics), "every newline is part of CRLF");
	for (const line of ics.split("\r\n")) assert.ok(octets(line) <= 75);
	const lines = unfold(ics).split("\r\n");
	assert.equal(lines[0], "BEGIN:VCALENDAR");
	assert.ok(lines.includes("VERSION:2.0"));
	assert.ok(lines.some((line) => line.startsWith("PRODID:")));
	assert.ok(lines.includes("X-WR-CALNAME:Team\\, do"));
	assert.ok(lines.includes("DTSTAMP:20261202T000000Z"));
	assert.ok(lines.includes("DTSTART:20261218T230000"));
	assert.ok(lines.includes("DTEND:20261219T013000"), "end rolls into the next day");
	assert.ok(lines.includes("SUMMARY:Drinks\\; then more\\, maybe"));
	assert.ok(lines.includes("DESCRIPTION:Line one\\nLine two"));
	assert.ok(lines.includes("LOCATION:The Pub\\, 1 High St"));
	assert.ok(lines.includes("GEO:53.800000;-1.550000"));
	assert.ok(lines.includes("URL:https://christmasdo.app/p/abc"));
	assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 1);
	assert.equal(lines.at(-2), "END:VCALENDAR");
});

const party = {
	id: "55555555-5555-4555-8555-555555555555",
	name: "Acme Christmas Do 🎄",
	eventDate: "2026-12-31",
	startTime: "19:00",
	areaLabel: "Leeds, UK",
	areaLat: 53.8,
	areaLon: -1.55,
	notes: null,
};
const base = { notes: null, venueName: null, venueAddress: null, lat: null, lon: null, kind: "other" };

test("buildPartyCalendar: a whole-evening party event when there are no items", () => {
	const lines = unfold(buildPartyCalendar({ party, items: [], partyUrl: "https://christmasdo.app/p/x", now: new Date(0) })).split("\r\n");
	assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 1);
	assert.ok(lines.includes(`UID:party-${party.id}@christmasdo.app`));
	assert.ok(lines.includes("DTSTART:20261231T190000"));
	assert.ok(lines.includes("DTEND:20270101T000000"));
	assert.ok(lines.includes("LOCATION:Leeds\\, UK"));
	assert.ok(lines.includes("GEO:53.800000;-1.550000"));
	assert.ok(lines.includes("URL:https://christmasdo.app/p/x"));
});

test("buildPartyCalendar: one event per item with rollover past midnight on New Year's Eve", () => {
	const items = [
		{ ...base, id: "i1", startTime: "19:00", endTime: "21:00", title: "Dinner", kind: "food", venueName: "Bistro", venueAddress: "1 High St", lat: 53.79, lon: -1.54 },
		{ ...base, id: "i2", startTime: "23:00", endTime: "01:30", title: "Countdown drinks", kind: "drinks" },
		{ ...base, id: "i3", startTime: "01:30", endTime: null, title: "Taxi home", kind: "travel", notes: "Book ahead" },
	];
	const ics = buildPartyCalendar({ party, items, partyUrl: "https://christmasdo.app/p/x", now: new Date(0) });
	const lines = unfold(ics).split("\r\n");
	assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 4);
	assert.ok(lines.includes("UID:i1@christmasdo.app"));
	assert.ok(lines.includes("LOCATION:Bistro\\, 1 High St"));
	assert.ok(lines.includes("GEO:53.790000;-1.540000"));
	assert.ok(lines.includes("DTSTART:20261231T230000"));
	assert.ok(lines.includes("DTEND:20270101T013000"));
	assert.ok(lines.includes("DTSTART:20270101T013000"), "item after midnight starts on the next day");
	assert.ok(lines.includes("DTEND:20270101T033000"), "open-ended item gets a two hour block");
	// Party event spans the full night.
	const partyIndex = lines.indexOf(`UID:party-${party.id}@christmasdo.app`);
	assert.equal(lines[partyIndex + 2], "DTSTART:20261231T190000");
	assert.equal(lines[partyIndex + 3], "DTEND:20270101T033000");
	assert.ok(lines.some((line) => line.startsWith("SUMMARY:Acme Christmas Do 🎄")));
	for (const line of ics.split("\r\n")) assert.ok(octets(line) <= 75);
});

test("googleCalendarUrl caps long details but keeps the party link", () => {
	const items = Array.from({ length: 25 }, (_, index) => ({ ...base, id: `i${index}`, startTime: "19:00", endTime: null, title: "x".repeat(80) }));
	const url = new URL(googleCalendarUrl({ party: { ...party, notes: "n".repeat(1000) }, items, partyUrl: "https://christmasdo.app/p/x" }));
	const details = url.searchParams.get("details");
	assert.ok([...details].length <= GOOGLE_DETAILS_MAX, String(details.length));
	assert.ok(details.endsWith("https://christmasdo.app/p/x"));
	assert.ok(url.href.length < 4000);
});

test("googleCalendarUrl builds a template link with floating dates", () => {
	const url = new URL(googleCalendarUrl({
		party,
		items: [{ ...base, id: "i1", startTime: "20:00", endTime: "23:00", title: "Dinner", venueName: "Bistro" }],
		partyUrl: "https://christmasdo.app/p/x",
	}));
	assert.equal(url.origin + url.pathname, "https://calendar.google.com/calendar/render");
	assert.equal(url.searchParams.get("action"), "TEMPLATE");
	assert.equal(url.searchParams.get("text"), party.name);
	assert.equal(url.searchParams.get("dates"), "20261231T190000/20261231T230000");
	assert.equal(url.searchParams.get("location"), "Bistro");
	assert.match(url.searchParams.get("details"), /20:00–23:00 Dinner \(Bistro\)/);
});
