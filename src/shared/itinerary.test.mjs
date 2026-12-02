import assert from "node:assert/strict";
import { test } from "node:test";
import {
	durationMinutes, effectiveEndOffset, eveningSpan, formatDuration, minutesToTime, osmWalkingDirectionsUrl,
	pickTopVoted, proposeFromPicks, scheduleItems, timeToMinutes,
} from "./itinerary.ts";

test("time helpers convert, wrap and measure across midnight", () => {
	assert.equal(timeToMinutes("19:30"), 1170);
	assert.equal(minutesToTime(1170), "19:30");
	assert.equal(minutesToTime(1440 + 90), "01:30");
	assert.equal(minutesToTime(-30), "23:30");
	assert.equal(durationMinutes("18:00", "20:00"), 120);
	assert.equal(durationMinutes("23:00", "01:30"), 150);
	assert.equal(durationMinutes("20:00", "20:00"), 1440);
	assert.equal(formatDuration(45), "45 min");
	assert.equal(formatDuration(120), "2h");
	assert.equal(formatDuration(150), "2h 30m");
});

const item = (startTime, endTime = null) => ({ startTime, endTime });

test("scheduleItems rolls later items past midnight and flags small backwards steps", () => {
	const scheduled = scheduleItems([item("18:00", "20:00"), item("20:00"), item("23:00", "01:30"), item("00:30", "02:00")]);
	assert.deepEqual(scheduled.map((entry) => [entry.startOffset, entry.endOffset, entry.dayOffset, entry.outOfOrder]), [
		[1080, 1200, 0, false],
		[1200, null, 0, false],
		[1380, 1530, 0, false],
		[1470, 1560, 1, false],
	]);
	const backwards = scheduleItems([item("20:00"), item("19:45")]);
	assert.equal(backwards[1].startOffset, 1185);
	assert.equal(backwards[1].outOfOrder, true);
	assert.equal(backwards[1].dayOffset, 0);
	// Stays on the next day once rolled over.
	const late = scheduleItems([item("23:30"), item("00:15"), item("01:00")]);
	assert.deepEqual(late.map((entry) => entry.startOffset), [1410, 1455, 1500]);
});

test("scheduleItems seeds with the party start time so a first item after midnight rolls over", () => {
	assert.equal(scheduleItems([item("01:00")], "19:00")[0].startOffset, 1500);
	assert.equal(scheduleItems([item("01:00")], "19:00")[0].dayOffset, 1);
	// A first item a little before the party start stays the same evening and is not flagged.
	const early = scheduleItems([item("18:00"), item("19:00")], "18:30");
	assert.deepEqual(early.map((entry) => [entry.startOffset, entry.outOfOrder]), [[1080, false], [1140, false]]);
	assert.equal(scheduleItems([item("01:00")])[0].startOffset, 60, "no seed: first item is on the party date");
	assert.deepEqual(eveningSpan("19:00", [item("00:30", "02:00")]), { start: 1140, end: 1560 });
});

test("effectiveEndOffset uses the next start or a two-hour default for open-ended items", () => {
	const scheduled = scheduleItems([item("18:00"), item("19:00"), item("22:00")]);
	assert.equal(effectiveEndOffset(scheduled, 0), 1140);
	assert.equal(effectiveEndOffset(scheduled, 2), 1320 + 120);
});

test("eveningSpan covers all items, or the whole evening when there are none", () => {
	assert.deepEqual(eveningSpan(null, []), { start: 1080, end: 1440 });
	assert.deepEqual(eveningSpan("19:30", []), { start: 1170, end: 1440 });
	assert.deepEqual(eveningSpan("23:00", []), { start: 1380, end: 1560 });
	assert.deepEqual(eveningSpan("18:00", [item("18:30", "20:00"), item("23:00", "01:30")]), { start: 1080, end: 1530 });
});

test("osmWalkingDirectionsUrl builds a foot route", () => {
	assert.equal(
		osmWalkingDirectionsUrl({ lat: 53.8, lon: -1.55 }, { lat: 53.801234567, lon: -1.5 }),
		"https://www.openstreetmap.org/directions?engine=fossgis_osrm_foot&route=53.8%2C-1.55%3B53.801235%2C-1.5",
	);
});

const venue = (id, name, extra = {}) => ({ id, type: "node", lat: 53.8, lon: -1.55, tags: { name }, ...extra });

test("pickTopVoted picks the most-voted shortlisted venue per category in activities → food → drinks order", () => {
	const snapshot = {
		types: ["drinks", "food", "activities"],
		results: {
			activities: [venue("a1", "Bowling"), venue("a2", "Escape Room")],
			food: [venue("f1", "Bistro", { address: "1 High St, Leeds" }), venue("f2", "Curry House", { tags: { name: "Curry House", "addr:street": "Mill Rd", "addr:housenumber": "4", "addr:city": "Leeds" } })],
			drinks: [venue("d1", "Not shortlisted")],
		},
	};
	const zero = { activities: 0, food: 0, drinks: 0 };
	const shortlist = [
		{ venueId: "a1", addedAt: 1, votes: { ...zero, activities: 1 } },
		{ venueId: "a2", addedAt: 2, votes: { ...zero, activities: 3 } },
		{ venueId: "f1", addedAt: 3, votes: zero },
		{ venueId: "f2", addedAt: 4, votes: zero },
	];
	const picks = pickTopVoted(snapshot, shortlist);
	assert.deepEqual(picks.map((pick) => [pick.category, pick.venueId, pick.votes]), [["activities", "a2", 3], ["food", "f1", 0]]);
	assert.equal(picks[1].address, "1 High St, Leeds");
	const curry = pickTopVoted({ ...snapshot, types: ["food"] }, [{ venueId: "f2", addedAt: 1, votes: zero }]);
	assert.equal(curry[0].address, "4 Mill Rd, Leeds");
	assert.deepEqual(pickTopVoted(snapshot, []), []);
});

test("proposeFromPicks chains activity 2h → food 2h → open-ended drinks from the start time", () => {
	const pick = (category, name) => ({ category, venueId: name, name, address: null, lat: 1, lon: 2, votes: 1 });
	const proposal = proposeFromPicks([pick("activities", "Bowling"), pick("food", "Bistro"), pick("drinks", "The Pub")], "22:00");
	assert.deepEqual(proposal.map((entry) => [entry.kind, entry.startTime, entry.endTime, entry.title]), [
		["activity", "22:00", "00:00", "Kick off at Bowling"],
		["food", "00:00", "02:00", "Dinner at Bistro"],
		["drinks", "02:00", null, "Drinks at The Pub"],
	]);
	assert.equal(proposeFromPicks([pick("food", "Bistro")], null)[0].startTime, "18:00");
	const long = proposeFromPicks([pick("food", "x".repeat(200))], "19:00")[0];
	assert.equal([...long.title].length, 80);
	assert.ok(long.title.endsWith("…"));
	// Drinks before something else get an end time so the next item follows on.
	const [drinks, food] = proposeFromPicks([pick("drinks", "Pub"), pick("food", "Bistro")], "18:00");
	assert.equal(drinks.endTime, "20:00");
	assert.equal(food.startTime, "20:00");
});
