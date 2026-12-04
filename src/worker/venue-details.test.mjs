import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { callApi } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";
import {
	DETAILS_AI_DAILY_LIMIT, DETAILS_DAILY_LIMIT, DETAILS_PER_NETWORK_PER_HOUR, acceptAiSummary, formatOpeningHours, osmDetails,
} from "./lib/venue-details.ts";
import {
	BOT_USER_AGENT, MAX_PAGE_BYTES, cleanDescription, extractPageMeta, robotsAllows, safePublicUrl,
} from "./lib/venue-web.ts";

const GEOAPIFY_API_KEY = "test-api-key";
const DAY_MS = 24 * 60 * 60 * 1000;

/** A Geoapify Place Details feature's properties; `tags` are OSM tags (datasource.raw). */
function place(placeId, osmId, name, tags = {}, extra = {}) {
	return {
		place_id: placeId, name, lat: 53.96, lon: -1.08, address_line1: name, address_line2: "High Street, York",
		categories: ["catering.pub"], feature_type: "details",
		datasource: { raw: { osm_type: "n", osm_id: osmId, name, ...tags } },
		...extra,
	};
}

const html = (head, body = "<p>Hello</p>") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const htmlResponse = (text, headers = {}) => new Response(text, { headers: { "Content-Type": "text/html; charset=utf-8", ...headers } });

/**
 * Stubs fetch. `places` maps place_id → properties; `web` maps "https://host/path" → Response | (url, init) => Response.
 * Unknown web URLs 404 (robots.txt 404 = allowed). Every call is recorded.
 */
async function withFetch({ places = {}, web = {}, failPlaces = false }, action) {
	const original = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (input, init = {}) => {
		const url = new URL(String(input));
		calls.push({ url, init });
		if (url.hostname === "api.geoapify.com") {
			if (failPlaces) return new Response("down", { status: 500 });
			const found = places[url.searchParams.get("id")];
			return Response.json({ features: found ? [{ properties: found }] : [] });
		}
		const key = `${url.origin}${url.pathname}${url.search}`;
		const handler = web[key] ?? web[`${url.origin}${url.pathname}`];
		if (!handler) return new Response("not found", { status: 404 });
		return typeof handler === "function" ? handler(url, init) : handler.clone();
	};
	try {
		return await action(calls);
	} finally {
		globalThis.fetch = original;
	}
}

function fakeAi(answer = "A friendly traditional pub serving British food, handy for a relaxed team get-together.") {
	const ai = {
		calls: [],
		async run(model, input) {
			ai.calls.push({ model, input });
			return typeof answer === "function" ? answer(input) : { response: answer };
		},
	};
	return ai;
}

async function details(DB, query, { env = {}, ip = "203.0.113.7" } = {}) {
	const response = await app.request(`/api/venues/details?${new URLSearchParams(query)}`, {
		headers: ip ? { "CF-Connecting-IP": ip } : {},
	}, { DB, GEOAPIFY_API_KEY, ...env });
	return { status: response.status, data: await response.json(), headers: response.headers };
}

const webCalls = (calls) => calls.filter(({ url }) => url.hostname !== "api.geoapify.com").map(({ url }) => `${url.origin}${url.pathname}`);

/* ----- Pure helpers ----- */

test("safePublicUrl refuses private, odd and credentialed URLs", () => {
	for (const bad of ["http://localhost/", "http://127.0.0.1/", "http://10.0.0.1/", "http://[::1]/", "http://0x7f000001/", "http://2130706433/",
		"https://user:pass@pub.co.uk/", "https://pub.co.uk:8443/", "ftp://pub.co.uk/", "javascript:alert(1)", "http://intranet/", "http://pub.local/",
		"http://router.home.arpa/", "https://pub.internal/", "", "https://pub.co.uk/\nx", 42]) {
		assert.equal(safePublicUrl(bad), undefined, String(bad));
	}
	assert.equal(safePublicUrl("www.kingsarms.co.uk/menu")?.toString(), "https://www.kingsarms.co.uk/menu");
	assert.equal(safePublicUrl("http://pub.co.uk:80/a#frag")?.toString(), "http://pub.co.uk/a");
	assert.equal(safePublicUrl("/next", new URL("https://pub.co.uk/a"))?.toString(), "https://pub.co.uk/next");
	assert.equal(safePublicUrl("http://192.168.1.1/", new URL("https://pub.co.uk/a")), undefined);
});

test("robots.txt: our group beats *, longest rule wins, Allow wins ties, empty Disallow allows", () => {
	assert.equal(robotsAllows("User-agent: *\nDisallow: /", "/"), false);
	assert.equal(robotsAllows("User-agent: *\nDisallow:", "/"), true);
	assert.equal(robotsAllows("User-agent: *\nDisallow: /\n\nUser-agent: ChristmasDoBot\nAllow: /", "/"), true);
	assert.equal(robotsAllows("User-agent: *\nAllow: /\n\nUser-agent: christmasdobot\nDisallow: /", "/"), false);
	assert.equal(robotsAllows("User-agent: Googlebot\nDisallow: /", "/"), true);
	assert.equal(robotsAllows("User-agent: *\nDisallow: /private\n", "/"), true);
	assert.equal(robotsAllows("User-agent: *\nDisallow: /*.php$\n", "/index.php"), false);
	assert.equal(robotsAllows("User-agent: *\nDisallow: /*.php$\n", "/index.php?x"), true);
	assert.equal(robotsAllows("User-agent: *\nDisallow: /\nAllow: /$\n", "/"), true);
	assert.equal(robotsAllows("User-agent: a\nUser-agent: *\nDisallow: / # all\n", "/"), false);
});

test("page meta parsing, cleaning and boilerplate", () => {
	const meta = extractPageMeta(html(`<title>The Kings Arms &amp; Kitchen</title><meta property="og:description" content='OG text here'>
		<meta name="Description" content="A riverside pub &amp; kitchen with &#8220;proper&#8221; ales, roaring fires and a big function room upstairs.">`));
	assert.equal(meta.ogDescription, "OG text here");
	assert.equal(cleanDescription(meta.description), "A riverside pub & kitchen with “proper” ales, roaring fires and a big function room upstairs.");
	assert.equal(extractPageMeta(`<head></head><body><meta name="description" content="Body meta is ignored entirely here ok"></body>`).description, undefined);
	assert.equal(cleanDescription("Welcome to our website"), undefined);
	assert.equal(cleanDescription("Just another WordPress site"), undefined);
	assert.equal(cleanDescription("Home"), undefined);
	assert.equal(cleanDescription("Welcome to our website! Craft beer, pizza and shuffleboard by the river."), "Craft beer, pizza and shuffleboard by the river.");
	assert.equal(cleanDescription("<script>alert(1)</script> Cosy pub with open fires and real ales on tap."), "alert(1) Cosy pub with open fires and real ales on tap.");
	const long = cleanDescription(`${"Lovely pub with great food. ".repeat(30)}`);
	assert.ok(long.length <= 300);
});

test("opening hours read plainly; complex rules stay as written", () => {
	assert.equal(formatOpeningHours("Mo-Fr 12:00-23:00; Sa,Su 10:00-01:00; PH off"), "Mon–Fri 12:00–23:00; Sat, Sun 10:00–01:00; Bank holidays closed");
	assert.equal(formatOpeningHours("24/7"), "Open 24 hours");
	assert.equal(formatOpeningHours("Mo-Su 12:00-23:00 \"kitchen closes early\""), "Mo-Su 12:00-23:00 \"kitchen closes early\"");
	assert.equal(formatOpeningHours("Jan-Mar Mo-Fr 10:00-16:00"), "Jan-Mar Mo-Fr 10:00-16:00");
});

test("OSM facts: hours, cuisine, access, diets, capacity, description", () => {
	const osm = osmDetails(place("p1", 1, "Pub", {
		opening_hours: "Mo-Su 11:00-23:00", cuisine: "british;pizza", wheelchair: "limited", outdoor_seating: "yes", reservation: "recommended",
		"diet:vegan": "yes", "diet:vegetarian": "only", capacity: "120", description: "Historic coaching inn with a large heated beer garden.",
		"website:menu": "https://pub.co.uk/menu", live_music: "yes",
	}));
	assert.deepEqual(osm.facts.map((fact) => [fact.key, fact.value]), [
		["opening_hours", "Mon–Sun 11:00–23:00"], ["cuisine", "British, Pizza"], ["wheelchair", "Limited"], ["outdoor_seating", "Yes"],
		["reservation", "Recommended"], ["diet", "Vegetarian, Vegan"], ["live_music", "Yes"], ["menu", "View the menu"],
	]);
	assert.equal(osm.facts.at(-1).url, "https://pub.co.uk/menu");
	assert.equal(osm.capacity, 120);
	assert.equal(osm.description, "Historic coaching inn with a large heated beer garden.");
	assert.equal(osmDetails(place("p2", 2, "Pub", { capacity: "lots", "website:menu": "http://10.0.0.1/menu" })).capacity, undefined);
	assert.equal(osmDetails(place("p2", 2, "Pub", { "website:menu": "http://10.0.0.1/menu" })).facts.length, 0);
});

test("AI summaries are rejected when they claim more than the facts", () => {
	assert.equal(acceptAiSummary({ response: "A cosy pub serving British food, good for a relaxed team night out." }, "Pub"), "A cosy pub serving British food, good for a relaxed team night out.");
	assert.equal(acceptAiSummary({ choices: [{ message: { content: "<think>hmm</think>A lively bar with pizza and games for groups." } }] }, "Bar"), "A lively bar with pizza and games for groups.");
	for (const bad of ["Award-winning pub, the best in York.", "Seats 120 guests for parties.", "Menus from £25 per head.", "Established in 1820, a historic inn.",
		"See https://pub.co.uk for more.", "Short.", { nope: 1 }]) {
		assert.equal(acceptAiSummary(typeof bad === "string" ? { response: bad } : bad, "Pub"), undefined, JSON.stringify(bad));
	}
	assert.equal(acceptAiSummary({ response: "The 1846 Bar is a relaxed cocktail bar with small plates." }, "The 1846 Bar"), "The 1846 Bar is a relaxed cocktail bar with small plates.");
});

/* ----- Endpoint: sources and priority ----- */

test("validation: bad keys and place ids are 400; unknown profile venues 404", async () => {
	const DB = createTestD1();
	assert.equal((await details(DB, {})).status, 400);
	assert.equal((await details(DB, { key: "osm:node/abc" })).status, 400);
	assert.equal((await details(DB, { key: "osm:node/1", placeId: "../../etc" })).status, 400);
	const missing = await details(DB, { key: "venue:4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11" });
	assert.equal(missing.status, 404);
	assert.equal(typeof missing.data.error, "string");
});

test("OSM description wins over the website; facts and OSM attribution are returned; cached afterwards", async () => {
	const DB = createTestD1();
	const places = { p1: place("p1", 101, "The Kings Arms", { description: "Riverside pub famous for flooding, with real ales and a big beer garden.", website: "https://kingsarms.co.uk", opening_hours: "Mo-Su 12:00-23:00", capacity: "80" }) };
	await withFetch({ places }, async (calls) => {
		const first = await details(DB, { key: "osm:node/101", placeId: "p1" });
		assert.equal(first.status, 200);
		assert.equal(first.data.status, "ready");
		assert.deepEqual(first.data.description, { text: "Riverside pub famous for flooding, with real ales and a big beer garden.", source: "osm" });
		assert.deepEqual(first.data.capacity, { total: 80, source: "osm" });
		assert.equal(first.data.facts[0].value, "Mon–Sun 12:00–23:00");
		assert.ok(first.data.sources.some((source) => source.label.includes("OpenStreetMap")));
		assert.equal(first.headers.get("Cache-Control"), "private, max-age=300");
		assert.deepEqual(webCalls(calls), [], "the website isn't fetched when OSM already describes the venue");
		const second = await details(DB, { key: "osm:node/101", placeId: "p1" });
		assert.deepEqual(second.data, first.data);
		assert.equal(calls.length, 1, "served from the cache");
	});
	const row = DB.sqlite.prepare("SELECT status, expires_at - fetched_at AS ttl FROM venue_details_cache").get();
	assert.deepEqual({ ...row }, { status: "ok", ttl: 30 * DAY_MS });
});

test("website meta description: robots checked, homepage fetched with the bot UA, attribution returned", async () => {
	const DB = createTestD1();
	const places = { p2: place("p2", 102, "Luigi's", { website: "https://luigis.co.uk/menu?x=1" }) };
	const web = {
		"https://luigis.co.uk/robots.txt": new Response("User-agent: *\nDisallow: /admin\n", { headers: { "Content-Type": "text/plain" } }),
		"https://luigis.co.uk/": htmlResponse(html(`<meta name="description" content="Welcome to our website"><meta property="og:description" content="Family-run Italian with wood-fired pizza and a private dining room for up to forty.">`)),
	};
	await withFetch({ places, web }, async (calls) => {
		const { data } = await details(DB, { key: "osm:node/102", placeId: "p2" });
		assert.deepEqual(data.description, {
			text: "Family-run Italian with wood-fired pizza and a private dining room for up to forty.", source: "website", attributionUrl: "https://luigis.co.uk/",
		});
		assert.deepEqual(webCalls(calls), ["https://luigis.co.uk/robots.txt", "https://luigis.co.uk/"]);
		for (const { url, init } of calls.filter(({ url }) => url.hostname === "luigis.co.uk")) {
			assert.equal(init.headers["User-Agent"], BOT_USER_AGENT, url.toString());
			assert.equal(init.redirect, "manual");
		}
		assert.doesNotMatch(BOT_USER_AGENT, /@/);
	});
});

test("robots.txt disallow (for * or for us), 5xx robots and non-HTML pages give no website description", async () => {
	const cases = [
		[new Response("User-agent: *\nDisallow: /\n"), "disallowed for everyone"],
		[new Response("User-agent: ChristmasDoBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n"), "disallowed for us"],
		[new Response("oops", { status: 503 }), "robots unavailable"],
	];
	for (const [robots, label] of cases) {
		const DB = createTestD1();
		const places = { p3: place("p3", 103, "Bar", { website: "https://bar.co.uk" }) };
		const web = { "https://bar.co.uk/robots.txt": robots, "https://bar.co.uk/": htmlResponse(html(`<meta name="description" content="A fine bar with a long description text.">`)) };
		await withFetch({ places, web }, async (calls) => {
			const { data } = await details(DB, { key: "osm:node/103", placeId: "p3" });
			assert.equal(data.description, null, label);
			assert.deepEqual(webCalls(calls), ["https://bar.co.uk/robots.txt"], label);
		});
	}
	const DB = createTestD1();
	const places = { p3: place("p3", 103, "Bar", { website: "https://bar.co.uk" }) };
	await withFetch({ places, web: { "https://bar.co.uk/": new Response("{\"description\":\"json not html at all\"}", { headers: { "Content-Type": "application/json" } }) } }, async () => {
		assert.equal((await details(DB, { key: "osm:node/103", placeId: "p3" })).data.description, null);
	});
});

test("redirects: at most three, each re-validated (private targets refused) and robots-checked per origin", async () => {
	const redirect = (location) => () => new Response(null, { status: 301, headers: { Location: location } });
	const page = htmlResponse(html(`<meta name="description" content="Bowling, karaoke and pizza under one roof in the city centre.">`));
	const run = async (web) => {
		const DB = createTestD1();
		const places = { p4: place("p4", 104, "Lanes", { website: "http://lanes.co.uk" }) };
		return withFetch({ places, web }, async (calls) => ({ data: (await details(DB, { key: "osm:node/104", placeId: "p4" })).data, calls: webCalls(calls) }));
	};

	const three = await run({
		"http://lanes.co.uk/": redirect("https://lanes.co.uk/"),
		"https://lanes.co.uk/": redirect("https://www.lanes.co.uk/"),
		"https://www.lanes.co.uk/": redirect("/home"),
		"https://www.lanes.co.uk/home": page,
	});
	assert.equal(three.data.description?.source, "website");
	assert.equal(three.data.description.attributionUrl, "https://www.lanes.co.uk/home");
	assert.deepEqual(three.calls.filter((url) => url.endsWith("/robots.txt")),
		["http://lanes.co.uk/robots.txt", "https://lanes.co.uk/robots.txt", "https://www.lanes.co.uk/robots.txt"]);

	const four = await run({
		"http://lanes.co.uk/": redirect("https://lanes.co.uk/"),
		"https://lanes.co.uk/": redirect("https://lanes.co.uk/a"),
		"https://lanes.co.uk/a": redirect("https://lanes.co.uk/b"),
		"https://lanes.co.uk/b": redirect("https://lanes.co.uk/c"),
		"https://lanes.co.uk/c": page,
	});
	assert.equal(four.data.description, null);
	assert.ok(!four.calls.includes("https://lanes.co.uk/c"), "the fourth redirect is not followed");

	const privateHop = await run({ "http://lanes.co.uk/": redirect("http://169.254.169.254/latest/meta-data") });
	assert.equal(privateHop.data.description, null);
	assert.ok(!privateHop.calls.some((url) => url.includes("169.254")));
});

test("oversized pages: only the first 256 KB is read", async () => {
	const meta = `<meta name="description" content="Escape rooms and cocktails for teams of all sizes in town.">`;
	const padding = "x".repeat(MAX_PAGE_BYTES);
	for (const [head, expected] of [[`${meta}<!--${padding}-->`, "Escape rooms and cocktails for teams of all sizes in town."], [`<!--${padding}-->${meta}`, null]]) {
		const DB = createTestD1();
		let pulled = 0;
		const body = new TextEncoder().encode(html(head) + "y".repeat(4 * MAX_PAGE_BYTES));
		const stream = new ReadableStream({
			pull(controller) {
				if (pulled >= body.length) return controller.close();
				controller.enqueue(body.subarray(pulled, pulled + 16384));
				pulled += 16384;
			},
		});
		const places = { p5: place("p5", 105, "Rooms", { website: "https://rooms.co.uk" }) };
		await withFetch({ places, web: { "https://rooms.co.uk/": () => new Response(stream, { headers: { "Content-Type": "text/html" } }) } }, async () => {
			const { data } = await details(DB, { key: "osm:node/105", placeId: "p5" });
			assert.equal(data.description?.text ?? null, expected);
		});
		assert.ok(pulled <= MAX_PAGE_BYTES + 3 * 16384, `read ${pulled} bytes`);
	}
});

test("Wikipedia summary (via the wikipedia tag, or Wikidata's enwiki link) with CC BY-SA attribution", async () => {
	const summary = (title) => Response.json({
		type: "standard", title, extract: `${title} is a historic public house in York, England, on the bank of the River Ouse.`,
		content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${title.replace(/ /g, "_")}` } },
	});
	const DB = createTestD1();
	const places = {
		p6: place("p6", 106, "Kings Arms", { wikipedia: "en:Kings Arms, York" }),
		p7: place("p7", 107, "Ye Olde Starre", { wikidata: "Q42" }),
		p8: place("p8", 108, "Bad", { wikipedia: "en:Disambig" }),
	};
	const web = {
		"https://en.wikipedia.org/api/rest_v1/page/summary/Kings_Arms%2C_York": () => summary("Kings Arms, York"),
		"https://en.wikipedia.org/api/rest_v1/page/summary/Ye_Olde_Starre_Inn": () => summary("Ye Olde Starre Inn"),
		"https://en.wikipedia.org/api/rest_v1/page/summary/Disambig": () => Response.json({ type: "disambiguation", extract: "Disambig may refer to many things in many places." }),
		"https://www.wikidata.org/w/api.php": () => Response.json({ entities: { Q42: { sitelinks: { enwiki: { title: "Ye Olde Starre Inn" } } } } }),
	};
	await withFetch({ places, web }, async () => {
		const first = (await details(DB, { key: "osm:node/106", placeId: "p6" })).data;
		assert.equal(first.description.source, "wikipedia");
		assert.equal(first.description.attributionUrl, "https://en.wikipedia.org/wiki/Kings_Arms,_York");
		assert.ok(first.sources.some((source) => source.label.includes("CC BY-SA")));
		const second = (await details(DB, { key: "osm:node/107", placeId: "p7" })).data;
		assert.match(second.description.text, /^Ye Olde Starre Inn is a historic/);
		assert.equal((await details(DB, { key: "osm:node/108", placeId: "p8" })).data.description, null);
	});
});

test("AI summary is the last resort, labelled, built only from gathered facts, and capped per day", async () => {
	const DB = createTestD1();
	const places = {
		p9: place("p9", 109, "The Fox", { cuisine: "british" }),
		p10: place("p10", 110, "The Hare", { cuisine: "thai" }),
		p11: place("p11", 111, "No Facts", {}, { categories: [] }),
	};
	const ai = fakeAi();
	await withFetch({ places }, async () => {
		const { data } = await details(DB, { key: "osm:node/109", placeId: "p9" }, { env: { AI: ai } });
		assert.deepEqual(data.description, { text: "A friendly traditional pub serving British food, handy for a relaxed team get-together.", source: "ai" });
		assert.equal(ai.calls.length, 1);
		const prompt = ai.calls[0].input.messages[1].content;
		assert.match(prompt, /Name: The Fox/);
		assert.match(prompt, /Cuisine: British/);
		assert.ok(ai.calls[0].input.max_completion_tokens <= 200);

		DB.sqlite.prepare("UPDATE venue_details_usage SET count = ? WHERE kind = 'ai'").run(DETAILS_AI_DAILY_LIMIT);
		const capped = await details(DB, { key: "osm:node/110", placeId: "p10" }, { env: { AI: ai } });
		assert.equal(capped.data.description, null);
		assert.equal(ai.calls.length, 1, "no AI call over the daily cap");
	});
	const unsafe = fakeAi("The Fox has won three awards and seats 200.");
	const DB2 = createTestD1();
	await withFetch({ places }, async () => {
		assert.equal((await details(DB2, { key: "osm:node/109", placeId: "p9" }, { env: { AI: unsafe } })).data.description, null);
	});
});

test("a live business profile always wins (description, capacity, price); a non-live one is ignored", async () => {
	const DB = createTestD1();
	const now = Date.now();
	DB.sqlite.prepare(`INSERT INTO venues (id, source_key, name, lat, lon, venue_type, category, description, capacity_seated, capacity_standing,
		price_per_head_min_pence, price_per_head_max_pence, status, listing_status, created_at, updated_at)
		VALUES ('4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11', 'osm:node/120', 'Profile Pub', 53.96, -1.08, 'drinks', 'catering.pub', 'Our own words about the pub.', 60, 150, 2500, 4000, 'published', 'comped', ?, ?)`).run(now, now);
	const places = { p20: place("p20", 120, "Profile Pub", { description: "OSM words about the pub that should lose.", capacity: "999" }) };
	await withFetch({ places }, async () => {
		const { data } = await details(DB, { key: "osm:node/120", placeId: "p20" });
		assert.deepEqual(data.description, { text: "Our own words about the pub.", source: "profile" });
		assert.deepEqual(data.capacity, { seated: 60, standing: 150, source: "profile" });
		assert.deepEqual(data.pricePerHead, { minPence: 2500, maxPence: 4000, source: "profile" });
		const byId = await details(DB, { key: "venue:4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11" });
		assert.equal(byId.data.description.source, "profile");

		DB.sqlite.prepare("UPDATE venues SET listing_status = 'inactive'").run();
		const notLive = await details(DB, { key: "osm:node/120", placeId: "p20" });
		assert.deepEqual(notLive.data.description, { text: "OSM words about the pub that should lose.", source: "osm" });
		assert.deepEqual(notLive.data.capacity, { total: 999, source: "osm" });
		assert.equal(notLive.data.pricePerHead, undefined);
		assert.equal((await details(DB, { key: "venue:4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11" })).status, 404);
	});
});

/* ----- Cache, locks, failures ----- */

test("a forged place id never caches under another venue's key; not found and provider errors are cached briefly", async () => {
	const DB = createTestD1();
	const places = { p30: place("p30", 130, "Real") };
	await withFetch({ places }, async () => {
		const forged = await details(DB, { key: "osm:node/999", placeId: "p30" });
		assert.equal(forged.data.status, "ready");
		assert.deepEqual(forged.data.facts, []);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_details_cache").get().n, 0);

		await details(DB, { key: "osm:node/131", placeId: "gone" });
		const gone = DB.sqlite.prepare("SELECT status, expires_at - fetched_at AS ttl FROM venue_details_cache WHERE venue_key = 'osm:node/131'").get();
		assert.deepEqual({ ...gone }, { status: "failed", ttl: 3 * DAY_MS });
	});
	await withFetch({ failPlaces: true }, async (calls) => {
		const failed = await details(DB, { key: "osm:node/132", placeId: "p32" });
		assert.equal(failed.data.status, "unavailable");
		assert.equal(failed.headers.get("Cache-Control"), "no-store");
		const row = DB.sqlite.prepare("SELECT status, expires_at FROM venue_details_cache WHERE venue_key = 'osm:node/132'").get();
		assert.equal(row.status, "failed");
		assert.ok(row.expires_at - Date.now() <= 15 * 60 * 1000);
		await details(DB, { key: "osm:node/132", placeId: "p32" });
		assert.equal(calls.length, 1, "not retried straight away");
	});
});

test("concurrent requests for one venue: only the lock holder enriches; others get pending", async () => {
	const DB = createTestD1();
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	const original = globalThis.fetch;
	let geoapifyCalls = 0;
	globalThis.fetch = async (input) => {
		if (new URL(String(input)).hostname === "api.geoapify.com") {
			geoapifyCalls += 1;
			await gate;
			return Response.json({ features: [{ properties: place("p40", 140, "Busy", { cuisine: "pizza" }) }] });
		}
		return new Response("", { status: 404 });
	};
	try {
		const first = details(DB, { key: "osm:node/140", placeId: "p40" });
		await new Promise((resolve) => setTimeout(resolve, 20));
		const second = await details(DB, { key: "osm:node/140", placeId: "p40" });
		assert.equal(second.data.status, "pending");
		assert.equal(second.headers.get("Cache-Control"), "no-store");
		release();
		assert.equal((await first).data.status, "ready");
		assert.equal(geoapifyCalls, 1);
	} finally {
		globalThis.fetch = original;
	}
});

test("rate limits: per-network hourly and global daily caps stop uncached lookups (cached ones still served)", async () => {
	const DB = createTestD1();
	const places = {};
	for (let index = 0; index <= DETAILS_PER_NETWORK_PER_HOUR + 1; index += 1) places[`q${index}`] = place(`q${index}`, 1000 + index, `Venue ${index}`);
	await withFetch({ places }, async (calls) => {
		for (let index = 0; index < DETAILS_PER_NETWORK_PER_HOUR; index += 1) {
			assert.equal((await details(DB, { key: `osm:node/${1000 + index}`, placeId: `q${index}` }, { ip: "198.51.100.1" })).data.status, "ready");
		}
		const limited = await details(DB, { key: `osm:node/${1000 + DETAILS_PER_NETWORK_PER_HOUR}`, placeId: `q${DETAILS_PER_NETWORK_PER_HOUR}` }, { ip: "198.51.100.200" });
		assert.equal(limited.data.status, "limited", "same /24 network");
		assert.equal(limited.headers.get("Cache-Control"), "no-store");
		assert.equal(calls.length, DETAILS_PER_NETWORK_PER_HOUR);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_details_cache WHERE status = 'pending'").get().n, 0, "the lock is released");
		assert.equal((await details(DB, { key: "osm:node/1000", placeId: "q0" }, { ip: "198.51.100.1" })).data.status, "ready", "cached reads are not limited");
		assert.equal((await details(DB, { key: `osm:node/${1000 + DETAILS_PER_NETWORK_PER_HOUR}`, placeId: `q${DETAILS_PER_NETWORK_PER_HOUR}` }, { ip: "192.0.2.9" })).data.status, "ready", "another network");

		const day = new Date().toISOString().slice(0, 10);
		DB.sqlite.prepare("UPDATE venue_details_usage SET count = ? WHERE day = ? AND kind = 'enrich'").run(DETAILS_DAILY_LIMIT, day);
		const before = calls.length;
		const global = await details(DB, { key: `osm:node/${1001 + DETAILS_PER_NETWORK_PER_HOUR}`, placeId: `q${DETAILS_PER_NETWORK_PER_HOUR + 1}` }, { ip: "192.0.2.10" });
		assert.equal(global.data.status, "limited");
		assert.equal(calls.length, before);
	});
});

test("without a Geoapify key, map venues are unavailable (no fetch)", async () => {
	const DB = createTestD1();
	await withFetch({}, async (calls) => {
		const { data } = await details(DB, { key: "osm:node/5", placeId: "abc" }, { env: { GEOAPIFY_API_KEY: "" } });
		assert.equal(data.status, "unavailable");
		assert.equal(calls.length, 0);
	});
});

test("the cache is capped and expired failures are pruned", async () => {
	const DB = createTestD1();
	const now = Date.now();
	const insert = DB.sqlite.prepare("INSERT INTO venue_details_cache (venue_key, status, payload_json, fetched_at, expires_at) VALUES (?, ?, '{}', ?, ?)");
	insert.run("osm:node/77", "failed", now - 10, now - 1);
	DB.sqlite.exec("BEGIN");
	for (let index = 0; index < 5005; index += 1) insert.run(`geoapify:x${index}`, "ok", now, now + DAY_MS + index);
	DB.sqlite.exec("COMMIT");
	await withFetch({ places: { p50: place("p50", 150, "New") } }, async () => {
		await details(DB, { key: "osm:node/150", placeId: "p50" });
	});
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_details_cache").get().n, 5000);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_details_cache WHERE venue_key = 'osm:node/77'").get().n, 0);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_details_cache WHERE venue_key = 'osm:node/150'").get().n, 1);
});

/* ----- Organiser price reports ----- */

async function partyWithSearch(DB, venues) {
	const created = await callApi(DB, "POST", "/api/parties", { browserId: crypto.randomUUID(), body: { name: "Test Do", organiserName: "Olivia" } });
	assert.equal(created.status, 201);
	const { party, adminToken } = created.data;
	DB.sqlite.prepare("INSERT INTO searches (id, created_at, search_json, party_id) VALUES (?, ?, ?, ?)")
		.run(crypto.randomUUID(), Date.now(), JSON.stringify({ types: ["drinks"], results: { drinks: venues, food: [], activities: [] } }), party.id);
	return { party, adminToken };
}

const kingsArms = { id: "p60", sourceKey: "osm:node/160", tags: { name: "Kings Arms" } };
const report = (DB, partyId, adminToken, body) => callApi(DB, "PUT", `/api/parties/${partyId}/venue-prices`, { adminToken, body });

test("price reports: organiser only, validated, venue must be in the party's search, one per party per venue", async () => {
	const DB = createTestD1();
	const { party, adminToken } = await partyWithSearch(DB, [kingsArms, { id: "venue:4B5C3A52-5E7B-4C1E-9D55-2F3A8D0B6A11", tags: { name: "Profile" } }]);
	const member = crypto.randomUUID();
	await callApi(DB, "POST", `/api/parties/${party.id}/members`, { browserId: member, body: { displayName: "Sam" } });

	assert.equal((await callApi(DB, "PUT", `/api/parties/${party.id}/venue-prices`, { browserId: member, body: { venueKey: "osm:node/160", pricePerHeadPence: 3000 } })).status, 403);
	assert.equal((await callApi(DB, "GET", `/api/parties/${party.id}/venue-prices`, { browserId: member })).status, 403);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 99 })).status, 400);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 100001 })).status, 400);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 30.5 })).status, 400);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "nope", pricePerHeadPence: 3000 })).status, 400);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 3000, who: "me" })).status, 400);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/999", pricePerHeadPence: 3000 })).status, 409);
	assert.equal((await callApi(DB, "PUT", "/api/parties/4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11/venue-prices", { adminToken, body: { venueKey: "osm:node/160", pricePerHeadPence: 3000 } })).status, 404);

	const saved = await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 3000 });
	assert.equal(saved.status, 200);
	assert.equal(saved.data.report.pricePerHeadPence, 3000);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 3500 })).status, 200);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "venue:4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11", pricePerHeadPence: 2000 })).status, 200);
	const listed = await callApi(DB, "GET", `/api/parties/${party.id}/venue-prices`, { adminToken });
	assert.deepEqual(listed.data.reports.map((item) => [item.venueKey, item.pricePerHeadPence]).sort(),
		[["osm:node/160", 3500], ["venue:4b5c3a52-5e7b-4c1e-9d55-2f3a8d0b6a11", 2000]]);
	assert.equal(listed.headers.get("Cache-Control"), "no-store");

	assert.equal((await callApi(DB, "DELETE", `/api/parties/${party.id}/venue-prices?venueKey=${encodeURIComponent("osm:node/160")}`, { adminToken })).status, 200);
	assert.equal((await callApi(DB, "DELETE", `/api/parties/${party.id}/venue-prices?venueKey=${encodeURIComponent("osm:node/160")}`, { adminToken })).status, 404);
});

test("price reports: a party reports on at most 20 venues", async () => {
	const DB = createTestD1();
	const venues = Array.from({ length: 21 }, (_, index) => ({ id: `v${index}`, sourceKey: `osm:node/${500 + index}`, tags: { name: `V${index}` } }));
	const { party, adminToken } = await partyWithSearch(DB, venues);
	for (let index = 0; index < 20; index += 1) {
		assert.equal((await report(DB, party.id, adminToken, { venueKey: `osm:node/${500 + index}`, pricePerHeadPence: 2000 })).status, 200);
	}
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/520", pricePerHeadPence: 2000 })).status, 409);
	assert.equal((await report(DB, party.id, adminToken, { venueKey: "osm:node/500", pricePerHeadPence: 2500 })).status, 200, "updating is still fine");
});

test("organiser prices show from two organisers, count one organiser once, never name reporters, and vanish with the party", async () => {
	const DB = createTestD1();
	const first = await partyWithSearch(DB, [kingsArms]);
	const second = await partyWithSearch(DB, [kingsArms]);
	const query = { key: "osm:node/160", placeId: "p60" };
	await withFetch({ places: { p60: place("p60", 160, "Kings Arms") } }, async () => {
		await report(DB, first.party.id, first.adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 2949 });
		assert.equal((await details(DB, query)).data.pricePerHead, undefined, "one report is not shown");

		// The same organiser's second party doesn't make two reports.
		const cookie = first.adminToken;
		const again = await callApi(DB, "POST", "/api/parties", { adminToken: cookie, browserId: crypto.randomUUID(), body: { name: "Again", organiserName: "Olivia" } });
		DB.sqlite.prepare("INSERT INTO searches (id, created_at, search_json, party_id) VALUES (?, ?, ?, ?)")
			.run(crypto.randomUUID(), Date.now(), JSON.stringify({ results: { drinks: [kingsArms] } }), again.data.party.id);
		assert.equal((await report(DB, again.data.party.id, cookie, { venueKey: "osm:node/160", pricePerHeadPence: 3100 })).status, 200);
		assert.equal((await details(DB, query)).data.pricePerHead, undefined, "still one organiser");

		await report(DB, second.party.id, second.adminToken, { venueKey: "osm:node/160", pricePerHeadPence: 4520 });
		const shown = (await details(DB, query)).data;
		assert.deepEqual(shown.pricePerHead, { minPence: 3100, maxPence: 4500, source: "organisers", reports: 2 });
		assert.doesNotMatch(JSON.stringify(shown), new RegExp(`${first.party.id}|${second.party.id}|Olivia|Test Do`));

		const deleted = await callApi(DB, "DELETE", `/api/parties/${second.party.id}`, { adminToken: second.adminToken });
		assert.equal(deleted.status, 200);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_price_reports WHERE party_id = ?").get(second.party.id).n, 0);
		assert.equal((await details(DB, query)).data.pricePerHead, undefined, "back below the threshold");
	});
});

test("organiser price aggregation handles hundreds of reports within D1's parameter limit, trimming outliers", async () => {
	const DB = createTestD1();
	const { party } = await partyWithSearch(DB, [kingsArms]);
	const now = Date.now();
	const insertParty = DB.sqlite.prepare("INSERT INTO parties (id, name, admin_token_hash, created_at, updated_at) SELECT ?, name, admin_token_hash, created_at, updated_at FROM parties WHERE id = ?");
	const insertReport = DB.sqlite.prepare("INSERT INTO venue_price_reports (party_id, venue_key, reporter_user_id, price_per_head_pence, created_at, updated_at) VALUES (?, 'osm:node/160', NULL, ?, ?, ?)");
	DB.sqlite.exec("BEGIN");
	for (let index = 0; index < 150; index += 1) {
		const id = crypto.randomUUID();
		insertParty.run(id, party.id);
		insertReport.run(id, index === 0 ? 100 : index === 1 ? 100000 : 3000 + index, now, now);
	}
	DB.sqlite.exec("COMMIT");
	await withFetch({ places: { p60: place("p60", 160, "Kings Arms") } }, async () => {
		const { data } = await details(DB, { key: "osm:node/160", placeId: "p60" });
		assert.equal(data.pricePerHead.reports, 150);
		assert.equal(data.pricePerHead.minPence, 3000, "lowest outlier dropped");
		assert.equal(data.pricePerHead.maxPence, 3100, "highest outlier dropped");
	});
});
