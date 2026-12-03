import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { isSearchIntent, parseSearchIntent } from "../shared/search-intent.ts";
import {
	findNearbyReferences, findNearbyReferencesCached, referenceFromPlace, REFERENCE_LOOKUP_DAILY_LIMIT, venueNameMatches,
} from "./lib/reference-venues.ts";
import { validateSnapshot } from "./lib/search-snapshot.ts";
import { isReferencePlace, similarityScore } from "./lib/venue-ranking.ts";
import { AI_DAILY_LIMIT } from "./inference.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const json = { "Content-Type": "application/json" };
const london = { lat: 51.5072, lon: -0.1276 };

async function withFetch(handler, action) {
	const original = globalThis.fetch;
	const urls = [];
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input));
		urls.push(url);
		return handler(url, init);
	};
	try {
		return await action(urls);
	} finally {
		globalThis.fetch = original;
	}
}

const place = (properties) => ({ properties: { lat: 51.5, lon: -0.13, ...properties } });
const flightClub = place({
	place_id: "51fc", name: "Flight Club Victoria", categories: ["catering", "catering.bar"],
	address_line2: "2 Cardinal Place, London", datasource: { raw: { sport: "darts", "drink:cocktail": "yes" } },
});

test("venue names match chains and branches but not unrelated short names", () => {
	assert.equal(venueNameMatches("Flight Club Victoria", "Flight Club"), true);
	assert.equal(venueNameMatches("The Flight Club", "flight club"), true);
	assert.equal(venueNameMatches("Côte Brasserie", "Cote Brasserie"), true);
	assert.equal(venueNameMatches("Flightclubbers", "Flight Club"), false);
	assert.equal(venueNameMatches("Bar Bo", "Bo"), false);
	assert.equal(venueNameMatches("Bo", "Bo"), true);
});

test("a nearby place becomes a reference with taxonomy categories and OSM-tag keywords", () => {
	const reference = referenceFromPlace("Flight Club", flightClub.properties);
	assert.deepEqual(reference, {
		name: "Flight Club", source: "nearby", types: ["drinks"], categories: ["catering.bar"], keywords: ["cocktails", "darts"],
		placeId: "51fc", sourceKey: "geoapify:51fc", address: "2 Cardinal Place, London",
	});
	const indian = referenceFromPlace("Dishoom", { name: "Dishoom", place_id: "d1", categories: ["catering.restaurant"], datasource: { raw: { cuisine: "indian;regional" } } });
	assert.deepEqual(indian.categories, ["catering.restaurant.indian", "catering.restaurant.regional"]);
	assert.deepEqual(indian.types, ["food"]);
	assert.equal(referenceFromPlace("Dishoom", { name: "Dishoom", categories: ["commercial.shop"] }), undefined);
	assert.equal(referenceFromPlace("Dishoom", { name: "Wagamama", categories: ["catering.restaurant"] }), undefined);
});

test("nearby lookup uses a bounded, proximity-biased Places search and a geocoding fallback", async () => {
	await withFetch((url) => {
		if (url.pathname === "/v2/places") {
			return Response.json({ features: url.searchParams.get("name") === "Flight Club" ? [place({ name: "Unrelated" }), flightClub] : [] });
		}
		if (url.pathname === "/v1/geocode/search") {
			return Response.json({ features: url.searchParams.get("text") === "Hidden Gem"
				? [{ properties: { name: "Hidden Gem", place_id: "hg1" } }] : [] });
		}
		if (url.pathname === "/v2/place-details") {
			assert.equal(url.searchParams.get("id"), "hg1");
			return Response.json({ features: [place({ name: "Hidden Gem", place_id: "hg1", categories: ["entertainment.escape_game"] })] });
		}
		return new Response("nope", { status: 404 });
	}, async (urls) => {
		const found = await findNearbyReferences(["Flight Club", "Hidden Gem", "Nowhere", "Fourth"], { apiKey: "k", latitude: london.lat, longitude: london.lon });
		assert.equal(found.length, 3, "at most three names are looked up");
		assert.equal(found[0].placeId, "51fc");
		assert.deepEqual(found[1].categories, ["entertainment.escape_game"]);
		assert.equal(found[2], undefined);
		const places = urls.find((url) => url.pathname === "/v2/places");
		assert.equal(places.searchParams.get("bias"), `proximity:${london.lon},${london.lat}`);
		assert.match(places.searchParams.get("filter"), /^circle:-0\.1276,51\.5072,\d+$/);
		assert.ok(urls.length <= 9);
		assert.ok(!urls.some((url) => url.searchParams.get("name") === "Fourth" || url.searchParams.get("text") === "Fourth"));
	});
});

test("nearby lookup never throws on provider failures", async () => {
	await withFetch(() => { throw new Error("network down"); }, async () => {
		assert.deepEqual(await findNearbyReferences(["Flight Club"], { apiKey: "k", latitude: 0, longitude: 0 }), [undefined]);
	});
	await withFetch(() => new Response("{bad json", { status: 200 }), async () => {
		assert.deepEqual(await findNearbyReferences(["Flight Club"], { apiKey: "k", latitude: 0, longitude: 0 }), [undefined]);
	});
});

test("interpretation resolves 'like X' near the location and validates the request", async () => {
	await withFetch((url) => Response.json({ features: url.pathname === "/v2/places" ? [flightClub] : [] }), async () => {
		const response = await app.request("/api/interpret", {
			method: "POST", headers: json, body: JSON.stringify({ prompt: "Somewhere like Flight Club", location: { ...london, label: "London, England" } }),
		}, { GEOAPIFY_API_KEY: "k", DB: createTestD1() });
		assert.equal(response.status, 200);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		const { intent, source } = await response.json();
		assert.equal(source, "rules");
		assert.equal(intent.referenceVenues[0].source, "nearby");
		assert.equal(intent.referenceVenues[0].placeId, "51fc");
		assert.ok(intent.types.includes("activities") && intent.types.includes("drinks"));
		assert.equal(isSearchIntent(intent), true);
	});
	for (const body of [
		{ prompt: "x", location: { lat: 91, lon: 0 } }, { prompt: "x", location: { lat: "51", lon: 0 } },
		{ prompt: "x", location: { lat: 51, lon: 0, extra: "x" } }, { prompt: "x", location: { lat: 51, lon: 0, label: 5 } },
		{ prompt: "x", location: { lat: 51, lon: 0, label: "x".repeat(201) } }, { prompt: "x", extra: true },
	]) {
		const response = await app.request("/api/interpret", { method: "POST", headers: json, body: JSON.stringify(body) }, {});
		assert.equal(response.status, 400, JSON.stringify(body));
		assert.ok((await response.json()).error);
	}
});

test("when the daily AI cap is reached, example venues still resolve from curated knowledge", async () => {
	const DB = createTestD1();
	DB.sqlite.prepare("INSERT INTO ai_daily_usage (day, requests) VALUES (?, ?)").run(new Date().toISOString().slice(0, 10), AI_DAILY_LIMIT);
	let calls = 0;
	const AI = { run: async () => { calls++; return {}; } };
	const response = await app.request("/api/interpret", { method: "POST", headers: json, body: JSON.stringify({ prompt: "Similar to Dishoom" }) }, { AI, DB });
	const { intent, source } = await response.json();
	assert.equal(calls, 0);
	assert.equal(source, "rules");
	assert.deepEqual(intent.cuisineCategories, ["catering.restaurant.indian"]);
	assert.equal(intent.referenceVenues[0].source, "knowledge");
});

test("similarity ranking rewards shared categories, cuisine tags and keyword evidence", () => {
	const intent = { keywords: ["cocktails"], referenceVenues: [{ name: "Dishoom", source: "knowledge", types: ["food"], categories: ["catering.restaurant.indian"], keywords: ["cocktails"] }] };
	const indianCocktails = { name: "Bombay Cocktail Room", categories: ["catering.restaurant.indian"] };
	const indianTag = { name: "Spice House", categories: ["catering.restaurant"], datasource: { raw: { cuisine: "indian" } } };
	const plain = { name: "Spice Garden", categories: ["catering.restaurant"] };
	assert.ok(similarityScore(indianCocktails, intent) > similarityScore(indianTag, intent));
	assert.ok(similarityScore(indianTag, intent) > similarityScore(plain, intent));
	assert.equal(similarityScore(plain, {}), 0);
	assert.equal(similarityScore(indianCocktails, { referenceVenues: [{ ...intent.referenceVenues[0], source: "unknown", categories: [], keywords: [] }] }), 0);
	assert.equal(isReferencePlace({ name: "Dishoom Shoreditch" }, intent), true);
	assert.equal(isReferencePlace({ name: "Elsewhere", place_id: "x1" }, { referenceVenues: [{ ...intent.referenceVenues[0], placeId: "x1" }] }), true);
	assert.equal(isReferencePlace({ name: "Elsewhere" }, intent), false);
});

test("venue search ranks by similarity to the example venue and excludes it", async () => {
	const intent = parseSearchIntent("Somewhere similar to Dishoom");
	await withFetch((url) => {
		assert.equal(url.searchParams.get("categories"), "catering.restaurant.indian");
		return Response.json({ features: [
			place({ place_id: "near", name: "Curry Corner", categories: ["catering.restaurant.indian"], distance: 100 }),
			place({ place_id: "dishoom", name: "Dishoom Covent Garden", categories: ["catering.restaurant.indian"], distance: 50 }),
			place({ place_id: "far", name: "Chai Cocktail Club", categories: ["catering.restaurant.indian"], distance: 900, datasource: { raw: { cocktails: "yes" } } }),
		] });
	}, async () => {
		const params = new URLSearchParams({ lat: "51.5", lon: "-0.13", types: "food", groupSize: "10", radiusKm: "5", intent: JSON.stringify(intent) });
		const response = await app.request(`/api/venues?${params}`, {}, { GEOAPIFY_API_KEY: "k" });
		assert.equal(response.status, 200);
		const { results } = await response.json();
		assert.deepEqual(results.food.map((venue) => venue.tags.name), ["Chai Cocktail Club", "Curry Corner"]);
	});
});

test("intent keywords and example venues are part of the venue cache key", async () => {
	const DB = createTestD1();
	let calls = 0;
	await withFetch(() => { calls++; return Response.json({ features: [] }); }, async () => {
		const search = async (intent) => {
			const params = new URLSearchParams({ lat: "51.5", lon: "-0.13", types: "drinks", groupSize: "10", radiusKm: "5", intent: JSON.stringify(intent) });
			assert.equal((await app.request(`/api/venues?${params}`, {}, { GEOAPIFY_API_KEY: "k", DB })).status, 200);
		};
		await search(parseSearchIntent("A bar"));
		await search(parseSearchIntent("A bar"));
		assert.equal(calls, 1);
		await search(parseSearchIntent("A bar with karaoke"));
		await search(parseSearchIntent("A bar like Lucky Voice"));
		assert.equal(calls, 3);
	});
});

test("shared snapshots saved with the old intent shape still validate, and new intents round-trip", () => {
	const base = {
		location: { label: "York, UK", lat: 53.96, lon: -1.08 }, groupSize: 10, radiusKm: 5, types: ["activities", "food"],
		results: { activities: [], food: [], drinks: [] },
	};
	// Exactly what earlier versions saved (no drinkCategories / keywords / referenceVenues).
	const legacy = {
		types: ["activities", "food"],
		activityCategories: ["entertainment.bowling_alley", "entertainment.miniature_golf", "entertainment.amusement_arcade"],
		cuisineCategories: ["catering.restaurant.italian"], socialGames: true,
		details: ["Flight Club-style social darts", "bowling alleys", "mini-golf", "arcades", "Italian restaurants"],
		limitations: ["When Activities is selected, social-game alternatives and bars with explicit games data are included. Check the exact games and availability with venues."],
	};
	assert.deepEqual(validateSnapshot({ ...base, prompt: "like flight club", intent: legacy })?.intent, legacy);

	const current = parseSearchIntent("Something like Flight Club, then Italian, with cocktails");
	assert.ok(current.referenceVenues && current.keywords);
	assert.deepEqual(validateSnapshot({ ...base, intent: JSON.parse(JSON.stringify(current)) })?.intent, current);

	const reference = current.referenceVenues[0];
	for (const intent of [
		{ ...current, referenceVenues: [{ ...reference, name: "<b>x</b>" }] },
		{ ...current, referenceVenues: [{ ...reference, name: " padded " }] },
		{ ...current, referenceVenues: [{ ...reference, categories: ["catering.restaurant.martian"] }] },
		{ ...current, referenceVenues: [{ ...reference, placeId: "abc" }] },
		{ ...current, referenceVenues: [{ ...reference, extra: 1 }] },
		{ ...current, referenceVenues: [reference, { ...reference }] },
		{ ...current, referenceVenues: Array.from({ length: 4 }, (_, index) => ({ ...reference, name: `Venue ${index}` })) },
		{ ...current, keywords: ["not_a_keyword"] },
		{ ...current, drinkCategories: ["catering.restaurant.thai"] },
		{ ...current, types: ["activities", "food"], drinkCategories: ["catering.bar"] },
		{ ...current, unknown: [] },
	]) assert.equal(validateSnapshot({ ...base, intent }), undefined, JSON.stringify(intent).slice(0, 120));
});

test("nearby lookups are cached per name and area, including 'not found', but not provider errors", async () => {
	const DB = createTestD1();
	const lookup = { apiKey: "k", latitude: london.lat, longitude: london.lon };
	let failing = false;
	await withFetch((url) => {
		if (failing) return new Response("busy", { status: 503 });
		return Response.json({ features: url.pathname === "/v2/places" && url.searchParams.get("name") === "Flight Club" ? [flightClub] : [] });
	}, async (urls) => {
		const first = await findNearbyReferencesCached(DB, ["Flight Club", "Nowhere Bar"], lookup);
		assert.equal(first[0].placeId, "51fc");
		assert.equal(first[1], undefined);
		const calls = urls.length;
		// Same names a few hundred metres away: served from the cache, no provider calls.
		const second = await findNearbyReferencesCached(DB, ["flight club", "Nowhere Bar"], { ...lookup, latitude: lookup.latitude + 0.004 });
		assert.equal(urls.length, calls);
		assert.equal(second[0].name, "flight club");
		assert.equal(second[0].placeId, "51fc");
		assert.equal(second[1], undefined);
		assert.equal(DB.sqlite.prepare("SELECT count(*) AS n FROM reference_venue_cache").get().n, 2);
		assert.equal(DB.sqlite.prepare("SELECT lookups FROM reference_lookup_usage").get().lookups, 2);

		failing = true;
		assert.deepEqual(await findNearbyReferencesCached(DB, ["Broken Bar"], lookup), [undefined]);
		assert.equal(DB.sqlite.prepare("SELECT count(*) AS n FROM reference_venue_cache").get().n, 2, "errors are not cached");
	});
});

test("nearby lookups stop at the daily cap and are never made without D1", async () => {
	const DB = createTestD1();
	DB.sqlite.prepare("INSERT INTO reference_lookup_usage (day, lookups) VALUES (?, ?)").run(new Date().toISOString().slice(0, 10), REFERENCE_LOOKUP_DAILY_LIMIT);
	await withFetch(() => Response.json({ features: [flightClub] }), async (urls) => {
		assert.deepEqual(await findNearbyReferencesCached(DB, ["Flight Club"], { apiKey: "k", latitude: 0, longitude: 0 }), [undefined]);
		assert.deepEqual(await findNearbyReferencesCached(undefined, ["Flight Club"], { apiKey: "k", latitude: 0, longitude: 0 }), [undefined]);
		assert.equal(urls.length, 0);
		// Capped: the interpretation still describes Flight Club from the curated list.
		const response = await app.request("/api/interpret", {
			method: "POST", headers: json, body: JSON.stringify({ prompt: "Somewhere like Flight Club", location: london }),
		}, { GEOAPIFY_API_KEY: "k", DB });
		const { intent } = await response.json();
		assert.equal(intent.referenceVenues[0].source, "knowledge");
		assert.equal(urls.length, 0);
	});
});

test("only real venues are excluded by name; unidentified names never exclude anything", () => {
	const crown = { name: "The Crown", source: "unknown", types: [], categories: [], keywords: [] };
	assert.equal(isReferencePlace({ name: "The Crown Inn" }, { referenceVenues: [crown] }), false);
	const modelOnly = { name: "Sing Sing Shack", source: "knowledge", types: ["drinks"], categories: ["catering.bar"], keywords: [] };
	assert.equal(isReferencePlace({ name: "Sing Sing Shack" }, { referenceVenues: [modelOnly] }), false);
	const chain = { name: "Flight Club", source: "knowledge", types: ["activities"], categories: [], keywords: ["darts"] };
	assert.equal(isReferencePlace({ name: "Flight Club Shoreditch" }, { referenceVenues: [chain] }), true);
	const nearby = { ...crown, source: "nearby", placeId: "c1" };
	for (const other of ["Rose and Crown", "Crown Inn", "The Crown Inn"]) {
		assert.equal(isReferencePlace({ name: other, place_id: "x" }, { referenceVenues: [nearby] }), false, other);
	}
	assert.equal(isReferencePlace({ name: "the crown", place_id: "x" }, { referenceVenues: [nearby] }), true);
	assert.equal(isReferencePlace({ name: "The Crown", place_id: "other" }, { referenceVenues: [nearby] }), true);
	assert.equal(isReferencePlace({ name: "Elsewhere", place_id: "c1" }, { referenceVenues: [nearby] }), true);
});

test("social-game bars come from every bar category even when Drinks is narrowed", async () => {
	const intent = parseSearchIntent("Darts and then a nightclub");
	assert.deepEqual(intent.drinkCategories, ["adult.nightclub"]);
	const queried = [];
	await withFetch((url) => {
		queried.push(url.searchParams.get("categories"));
		return Response.json({ features: url.searchParams.get("categories").includes("catering.pub")
			? [place({ place_id: "dp", name: "Darts Pub", categories: ["catering.pub"], datasource: { raw: { sport: "darts" } } })] : [] });
	}, async () => {
		const params = new URLSearchParams({ lat: "51.5", lon: "-0.13", types: "activities,drinks", groupSize: "10", radiusKm: "5", intent: JSON.stringify(intent) });
		const { results } = await (await app.request(`/api/venues?${params}`, {}, { GEOAPIFY_API_KEY: "k" })).json();
		assert.deepEqual(results.activities.map((venue) => venue.tags.name), ["Darts Pub"]);
		assert.deepEqual(results.drinks, []);
	});
	assert.ok(queried.includes("adult.nightclub"));
	assert.ok(queried.includes("catering.bar,catering.biergarten,catering.pub,adult.nightclub"));
});

test("an excluded example venue stays out even as an injected business profile", async () => {
	const DB = createTestD1();
	const now = Date.now();
	const insert = DB.sqlite.prepare(`INSERT INTO venues (id, source_key, name, lat, lon, venue_type, category, status, listing_status, created_at, updated_at)
		VALUES (?, ?, ?, 51.5, -0.13, 'drinks', 'catering.bar', 'published', 'comped', ?, ?)`);
	insert.run(crypto.randomUUID(), "osm:node/42", "The Crown Bar & Kitchen", now, now);
	insert.run(crypto.randomUUID(), null, "Crown Inn", now, now);
	const crown = { name: "The Crown", source: "nearby", types: ["drinks"], categories: ["catering.bar"], keywords: [], placeId: "c1", sourceKey: "osm:node/42" };
	const intent = { ...parseSearchIntent("drinks"), referenceVenues: [crown] };
	await withFetch(() => Response.json({ features: [] }), async () => {
		const params = new URLSearchParams({ lat: "51.5", lon: "-0.13", types: "drinks", groupSize: "10", radiusKm: "5", intent: JSON.stringify(intent) });
		const response = await app.request(`/api/venues?${params}`, {}, { GEOAPIFY_API_KEY: "k", DB });
		assert.equal(response.status, 200);
		const { results } = await response.json();
		assert.deepEqual(results.drinks.map((venue) => venue.tags.name), ["Crown Inn"]);
		assert.match(results.drinks[0].id, /^venue:/);
	});
});
