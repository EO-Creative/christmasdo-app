/** "Search near a venue": the 0.5 km radius and the optional anchor on shared search snapshots. */
import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { validateSnapshot } from "./lib/search-snapshot.ts";
import { venueCacheKey } from "./venue-cache.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";
import { cleanAnchorText, formatRadius, isRadiusKm, parseSearchAnchor, RADIUS_OPTIONS_KM, searchCentreStep } from "../shared/venue-search.ts";

const json = { "Content-Type": "application/json" };

const snapshot = {
	location: { label: "York, UK", lat: 53.96, lon: -1.08 },
	groupSize: 10,
	radiusKm: 1,
	types: ["food"],
	results: {
		activities: [],
		food: [{ id: "restaurant-1", type: "node", lat: 53.961, lon: -1.081, category: "restaurant", distance: 120, tags: { name: "Test Restaurant" } }],
		drinks: [],
	},
};
const anchor = { name: "The Crown", venueId: "pub-1", lat: 53.9605, lon: -1.0802 };

async function withFetch(mock, action) {
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		return await action();
	} finally {
		globalThis.fetch = original;
	}
}

test("radius options include 0.5 km and nothing in between", () => {
	assert.deepEqual([...RADIUS_OPTIONS_KM], [0.5, 1, 2, 5, 10, 20]);
	for (const value of RADIUS_OPTIONS_KM) assert.equal(isRadiusKm(value), true);
	for (const value of [0, 0.25, 0.6, 1.5, 3, 50, "1", null, Number.NaN]) assert.equal(isRadiusKm(value), false);
	assert.equal(formatRadius(0.5), "500 m");
	assert.equal(formatRadius(1), "1 km");
});

test("venue search accepts a 0.5 km radius and queries a 500 m circle", async () => {
	const filters = [];
	await withFetch(async (input) => {
		filters.push(new URL(String(input)).searchParams.get("filter"));
		return Response.json({ features: [] });
	}, async () => {
		for (const radius of ["0.5", ".5"]) {
			const response = await app.request(`/api/venues?lat=53.96&lon=-1.08&types=food&groupSize=10&radiusKm=${radius}`, {}, { GEOAPIFY_API_KEY: "test" });
			assert.equal(response.status, 200);
		}
	});
	assert.deepEqual(filters, ["circle:-1.08,53.96,500", "circle:-1.08,53.96,500"]);
});

test("venue search rejects radii outside the allowed options", async () => {
	await withFetch(async () => assert.fail("no upstream call for an invalid radius"), async () => {
		for (const radius of ["0.25", "0.6", "3", "", " ", "abc", "1e9", "-0.5"]) {
			const response = await app.request(`/api/venues?lat=53.96&lon=-1.08&types=food&groupSize=10&radiusKm=${radius}`, {}, { GEOAPIFY_API_KEY: "test" });
			assert.equal(response.status, 400, `radius ${JSON.stringify(radius)}`);
			assert.match((await response.json()).error, /0\.5, 1, 2, 5, 10, or 20 km/);
		}
		const missing = await app.request("/api/venues?lat=53.96&lon=-1.08&types=food&groupSize=10", {}, { GEOAPIFY_API_KEY: "test" });
		assert.equal(missing.status, 400);
	});
});

test("the venue cache keys 0.5 km searches separately from 1 km ones", async () => {
	const base = { latitude: 53.96, longitude: -1.08, groupSize: 10, types: ["food"], filters: { activityCategories: [], cuisineCategories: [], socialGames: false } };
	const half = await venueCacheKey({ ...base, radiusKm: 0.5 });
	const one = await venueCacheKey({ ...base, radiusKm: 1 });
	assert.ok(half && one);
	assert.notEqual(half, one);
	assert.equal(await venueCacheKey({ ...base, radiusKm: 0.75 }), undefined);
});

test("parseSearchAnchor accepts a valid anchor and normalises its name", () => {
	assert.deepEqual(parseSearchAnchor(anchor), anchor);
	assert.deepEqual(parseSearchAnchor({ name: "  Plan stop  ", lat: 0, lon: 0 }), { name: "Plan stop", lat: 0, lon: 0 });
	assert.equal(Object.hasOwn(parseSearchAnchor({ name: "No id", lat: 1, lon: 1 }), "venueId"), false);
});

test("parseSearchAnchor rejects malformed anchors", () => {
	const malformed = [
		null, undefined, "The Crown", 42, [], [anchor],
		{ ...anchor, name: "" }, { ...anchor, name: "   " }, { ...anchor, name: "x".repeat(201) }, { ...anchor, name: 7 },
		{ ...anchor, name: "Line\nbreak" }, { ...anchor, venueId: "" }, { ...anchor, venueId: 12 }, { ...anchor, venueId: "x".repeat(201) },
		{ ...anchor, venueId: null }, { ...anchor, lat: 91 }, { ...anchor, lat: -91 }, { ...anchor, lon: 181 }, { ...anchor, lat: "53.9" },
		{ ...anchor, lat: Number.NaN }, { ...anchor, lon: Infinity }, { name: "Missing", lat: 1 }, { ...anchor, extra: true },
	];
	for (const value of malformed) assert.equal(parseSearchAnchor(value), undefined, JSON.stringify(value));
});

test("snapshot validation keeps a valid anchor, rejects a malformed one and loads legacy snapshots", () => {
	assert.deepEqual(validateSnapshot({ ...snapshot, anchor }).anchor, anchor);
	assert.equal(validateSnapshot({ ...snapshot, anchor: { ...anchor, lat: 200 } }), undefined);
	assert.equal(validateSnapshot({ ...snapshot, anchor: { ...anchor, evil: "<script>" } }), undefined);
	assert.equal(validateSnapshot({ ...snapshot, anchor: null }), undefined);
	const legacy = validateSnapshot({ ...snapshot, radiusKm: 5 });
	assert.ok(legacy);
	assert.equal(Object.hasOwn(legacy, "anchor"), false);
	assert.equal(validateSnapshot({ ...snapshot, radiusKm: 0.5 })?.radiusKm, 0.5);
	assert.equal(validateSnapshot({ ...snapshot, radiusKm: 0.25 }), undefined);
});

test("an anchor may carry its town search's types and radius, strictly validated", () => {
	const from = { types: ["drinks", "food"], radiusKm: 5 };
	assert.deepEqual(parseSearchAnchor({ ...anchor, from }), { ...anchor, from });
	assert.deepEqual(validateSnapshot({ ...snapshot, anchor: { ...anchor, from } }).anchor.from, from);
	for (const bad of [
		null, [], "town", { types: [], radiusKm: 5 }, { types: ["food", "food"], radiusKm: 5 }, { types: ["shopping"], radiusKm: 5 },
		{ types: ["food"], radiusKm: 3 }, { types: ["food"] }, { radiusKm: 5 }, { types: ["food"], radiusKm: 5, extra: 1 }, { types: "food", radiusKm: 5 },
	]) {
		assert.equal(parseSearchAnchor({ ...anchor, from: bad }), undefined, JSON.stringify(bad));
		assert.equal(validateSnapshot({ ...snapshot, anchor: { ...anchor, from: bad } }), undefined);
	}
});

test("cleanAnchorText strips control characters; map-area snapping scales with the radius", () => {
	assert.equal(cleanAnchorText("The\nCrown\t\u0000 Inn "), "The Crown Inn");
	assert.ok(parseSearchAnchor({ ...anchor, name: cleanAnchorText("The\r\nCrown") }));
	assert.equal(searchCentreStep(0.5), 0.0005);
	assert.equal(searchCentreStep(1), 0.001);
	assert.equal(searchCentreStep(5), 0.005);
	assert.equal(searchCentreStep(20), 0.005);
});

test("shared searches round-trip an anchor and still serve legacy snapshots without one", async () => {
	const DB = createTestD1();
	const save = (body) => app.request("/api/searches", { method: "POST", headers: json, body: JSON.stringify(body) }, { DB });

	const anchored = await save({ ...snapshot, radiusKm: 0.5, anchor });
	assert.equal(anchored.status, 201);
	const { id } = await anchored.json();
	const loaded = await (await app.request(`/api/searches/${id}`, {}, { DB })).json();
	assert.deepEqual(loaded.snapshot.anchor, anchor);
	assert.equal(loaded.snapshot.radiusKm, 0.5);
	assert.deepEqual(loaded.snapshot.location, snapshot.location);

	for (const bad of [{ ...anchor, lon: -500 }, { ...anchor, name: "" }, "The Crown", { ...anchor, venueId: ["pub-1"] }]) {
		assert.equal((await save({ ...snapshot, anchor: bad })).status, 400, JSON.stringify(bad));
	}

	// A snapshot stored before anchors existed (written straight to the table) still loads unchanged.
	const legacyId = crypto.randomUUID();
	DB.sqlite.prepare("INSERT INTO searches (id, created_at, search_json) VALUES (?, ?, ?)")
		.run(legacyId, Date.now(), JSON.stringify({ ...snapshot, radiusKm: 5 }));
	const legacy = await app.request(`/api/searches/${legacyId}`, {}, { DB });
	assert.equal(legacy.status, 200);
	const legacyBody = await legacy.json();
	assert.equal(legacyBody.snapshot.radiusKm, 5);
	assert.equal(Object.hasOwn(legacyBody.snapshot, "anchor"), false);
});
