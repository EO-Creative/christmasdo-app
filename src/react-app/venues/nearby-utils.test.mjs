import assert from "node:assert/strict";
import { test } from "node:test";
import { anchorContext, anchorFromVenue, formatDistance, itineraryAnchorOptions, shouldSearchMapArea, typesAround } from "./nearby-utils.ts";

test("anchorFromVenue uses the venue's name, id and coordinates", () => {
	assert.deepEqual(anchorFromVenue({ id: "pub-1", lat: 53.96, lon: -1.08, tags: { name: " The Crown " } }),
		{ name: "The Crown", venueId: "pub-1", lat: 53.96, lon: -1.08 });
	assert.deepEqual(anchorFromVenue({ id: "pub-2", center: { lat: 1, lon: 2 }, tags: { name: "Centre" } }),
		{ name: "Centre", venueId: "pub-2", lat: 1, lon: 2 });
	assert.equal(anchorFromVenue({ id: "x", lat: 1, lon: 2, tags: {} }), undefined);
	assert.equal(anchorFromVenue({ id: "x", tags: { name: "No coordinates" } }), undefined);
	assert.equal(anchorFromVenue({ id: "x", lat: 1, lon: 2, tags: { name: "y".repeat(300) } }).name.length, 200);
});

test("anchors from provider names with control characters still pass server validation", () => {
	assert.deepEqual(anchorFromVenue({ id: "pub-1", lat: 1, lon: 2, tags: { name: "The\nCrown\u0007" } }),
		{ name: "The Crown", venueId: "pub-1", lat: 1, lon: 2 });
	assert.deepEqual(anchorFromVenue({ id: "bad\nid", lat: 1, lon: 2, tags: { name: "Pub" } }), { name: "Pub", lat: 1, lon: 2 });
	assert.equal(anchorFromVenue({ id: "x", lat: 1, lon: 2, tags: { name: "\n\t" } }), undefined);
});

test("the map searches again only after moving a quarter of the radius", () => {
	const centre = { lat: 53.96, lon: -1.08 };
	const north = (meters) => ({ lat: centre.lat + meters / 111195, lon: centre.lon });
	assert.equal(shouldSearchMapArea(undefined, centre, 1), true);
	assert.equal(shouldSearchMapArea(centre, north(60), 0.5), false); // a ~55 m nudge keeps the anchor
	assert.equal(shouldSearchMapArea(centre, north(120), 0.5), false);
	assert.equal(shouldSearchMapArea(centre, north(130), 0.5), true);
	assert.equal(shouldSearchMapArea(centre, north(240), 1), false);
	assert.equal(shouldSearchMapArea(centre, north(260), 1), true);
	assert.equal(shouldSearchMapArea(centre, north(1200), 5), false);
	assert.equal(shouldSearchMapArea(centre, north(1300), 5), true);
	assert.equal(shouldSearchMapArea(centre, { lat: Number.NaN, lon: 0 }, 1), true);
});

test("typesAround selects every type but the anchor's own", () => {
	assert.deepEqual(typesAround("drinks", ["drinks"]), ["activities", "food"]);
	assert.deepEqual(typesAround("activities", []), ["food", "drinks"]);
	assert.deepEqual(typesAround(undefined, ["food"]), ["food"]);
	assert.deepEqual(typesAround(undefined, []), ["activities", "food", "drinks"]);
});

test("distances and context read naturally", () => {
	assert.equal(formatDistance(3), "10 m");
	assert.equal(formatDistance(347), "350 m");
	assert.equal(formatDistance(998), "1.0 km");
	assert.equal(formatDistance(1234), "1.2 km");
	assert.equal(anchorContext({ name: "The Crown", lat: 0, lon: 0 }, 1), "Within 1 km of The Crown");
	assert.equal(anchorContext({ name: "The Crown", lat: 0, lon: 0 }, 0.5), "Within 500 m of The Crown");
});

test("only itinerary stops with coordinates become anchors", () => {
	const base = { position: 0, endTime: null, notes: null, venueAddress: null, createdAt: 0 };
	const options = itineraryAnchorOptions([
		{ ...base, id: "a", startTime: "18:00", title: "Drinks", venueName: "The Crown", lat: 53.9, lon: -1.1, venueId: "pub-1", kind: "drinks" },
		{ ...base, id: "b", startTime: "20:00", title: "Dinner", venueName: null, lat: 53.8, lon: -1.2, venueId: null, kind: "food" },
		{ ...base, id: "c", startTime: "22:00", title: "Taxi", venueName: null, lat: null, lon: null, venueId: null, kind: "travel" },
		{ ...base, id: "d", startTime: "23:00", title: "Meet", venueName: "Station", lat: 53.7, lon: -1.3, venueId: null, kind: "meet" },
	]);
	assert.deepEqual(options, [
		{ id: "a", label: "18:00 · The Crown", anchor: { name: "The Crown", venueId: "pub-1", lat: 53.9, lon: -1.1 }, type: "drinks" },
		{ id: "b", label: "20:00 · Dinner", anchor: { name: "Dinner", lat: 53.8, lon: -1.2 }, type: "food" },
		{ id: "d", label: "23:00 · Station", anchor: { name: "Station", lat: 53.7, lon: -1.3 }, type: undefined },
	]);
});
