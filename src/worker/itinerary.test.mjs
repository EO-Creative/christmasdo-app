import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { publicOrigin } from "../shared/ics.ts";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const guestBrowser = "22222222-2222-4222-8222-222222222222";
const strangerBrowser = "33333333-3333-4333-8333-333333333333";
const missingParty = "44444444-4444-4444-8444-444444444444";
const missingItem = "66666666-6666-4666-8666-666666666666";

async function call(DB, method, path, { body, browserId, adminToken } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(browserId ? { "X-Browser-Id": browserId } : {}),
			...(adminToken ? { "X-Party-Admin": adminToken } : {}),
		},
		...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
	}, { DB });
	const text = await response.text();
	const json = response.headers.get("Content-Type")?.includes("json");
	return { status: response.status, headers: response.headers, text, data: json && text ? JSON.parse(text) : undefined };
}

/** A party with an organiser (admin) and a joined guest. */
async function setup(overrides = {}) {
	const DB = createTestD1();
	const created = await call(DB, "POST", "/api/parties", {
		browserId: organiserBrowser,
		body: { name: "Acme Christmas Do", organiserName: "Olivia", eventDate: "2026-12-18", startTime: "18:30", ...overrides },
	});
	assert.equal(created.status, 201, created.text);
	const { party, adminToken } = created.data;
	const joined = await call(DB, "POST", `/api/parties/${party.id}/members`, { browserId: guestBrowser, body: { name: "Gus" } });
	assert.ok(joined.status === 200 || joined.status === 201, joined.text);
	const base = `/api/parties/${party.id}/itinerary`;
	const admin = (method, path, body) => call(DB, method, path, { body, browserId: organiserBrowser, adminToken });
	return { DB, party, adminToken, base, admin };
}

const dinner = {
	startTime: "19:00", endTime: "21:00", title: "Dinner at Bistro", kind: "food", notes: "Set menu\nVeggie options",
	venueName: "Bistro", venueAddress: "1 High St, Leeds", lat: 53.8, lon: -1.55, venueId: "node/123",
};

test("organiser adds items; members list them in order with all fields", async () => {
	const { base, admin, DB } = await setup();
	const first = await admin("POST", base, dinner);
	assert.equal(first.status, 201, first.text);
	assert.equal(first.data.item.position, 0);
	assert.equal(first.data.item.notes, "Set menu\nVeggie options");
	const second = await admin("POST", base, { startTime: "23:00", endTime: "01:30", title: "  Late drinks  " });
	assert.equal(second.status, 201, second.text);
	assert.equal(second.data.item.position, 1);
	assert.equal(second.data.item.kind, "other");
	assert.equal(second.data.item.title, "Late drinks");
	assert.equal(second.data.item.venueName, null);

	const listed = await call(DB, "GET", base, { browserId: guestBrowser });
	assert.equal(listed.status, 200);
	assert.equal(listed.headers.get("Cache-Control"), "no-store");
	assert.deepEqual(listed.data.items.map((item) => item.title), ["Dinner at Bistro", "Late drinks"]);
	assert.equal(listed.data.limit, 25);
	assert.deepEqual(Object.keys(listed.data.items[0]).sort(), [
		"createdAt", "endTime", "id", "kind", "lat", "lon", "notes", "position", "startTime", "title", "venueAddress", "venueId", "venueName",
	]);
});

test("auth: anyone with the link reads, only the organiser writes", async () => {
	const { base, DB, party } = await setup();
	// Reads are public to anyone with the link (the same data is in the public calendar feed).
	assert.equal((await call(DB, "GET", base, { browserId: strangerBrowser })).status, 200);
	assert.equal((await call(DB, "GET", base)).status, 200);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/itinerary`, { browserId: guestBrowser })).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/not-a-uuid/itinerary", { browserId: guestBrowser })).status, 400);

	const guestPost = await call(DB, "POST", base, { browserId: guestBrowser, body: dinner });
	assert.equal(guestPost.status, 403);
	assert.match(guestPost.data.error, /organiser/);
	assert.equal((await call(DB, "PUT", base, { browserId: guestBrowser, body: { items: [] } })).status, 403);
	assert.equal((await call(DB, "PUT", `${base}/order`, { browserId: guestBrowser, body: { ids: [] } })).status, 403);
	assert.equal((await call(DB, "PATCH", `${base}/${missingItem}`, { browserId: guestBrowser, body: { title: "x" } })).status, 403);
	assert.equal((await call(DB, "DELETE", `${base}/${missingItem}`, { browserId: guestBrowser })).status, 403);
	assert.equal((await call(DB, "POST", base, { browserId: guestBrowser, adminToken: "x".repeat(43), body: dinner })).status, 403);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM itinerary_items").get().n, 0);
	assert.ok(party.id);
});

test("validation rejects bad input with { error }", async () => {
	const { base, admin } = await setup();
	const cases = [
		[{ ...dinner, startTime: "7pm" }, /start time/],
		[{ ...dinner, startTime: "24:00" }, /start time/],
		[{ ...dinner, endTime: "25:00" }, /end time/],
		[{ ...dinner, endTime: "19:00" }, /different/],
		[{ ...dinner, title: "" }, /Title is required/],
		[{ ...dinner, title: "x".repeat(81) }, /80 characters/],
		[{ ...dinner, title: "bad\u0007title" }, /unsupported/],
		[{ ...dinner, notes: "x".repeat(301) }, /300 characters/],
		[{ ...dinner, kind: "party" }, /Kind must be/],
		[{ ...dinner, lat: 91 }, /latitude/],
		[{ ...dinner, lon: "1" }, /longitude/],
		[{ ...dinner, lon: null }, /both latitude and longitude/],
		[{ ...dinner, venueId: 5 }, /venue reference/],
		[{ ...dinner, venueName: "x".repeat(201) }, /200 characters/],
		[{ ...dinner, colour: "red" }, /Unknown field: colour/],
	];
	for (const [body, message] of cases) {
		const response = await admin("POST", base, body);
		assert.equal(response.status, 400, `${JSON.stringify(body).slice(0, 80)} → ${response.text}`);
		assert.match(response.data.error, message);
	}
	assert.equal((await admin("POST", base, "[1]")).status, 400);
	assert.equal((await admin("POST", base, "{nope")).status, 400);
});

test("items are capped at 25 per party", async () => {
	const { base, admin, DB } = await setup();
	for (let index = 0; index < 25; index++) {
		assert.equal((await admin("POST", base, { startTime: "18:00", title: `Item ${index}` })).status, 201);
	}
	const over = await admin("POST", base, { startTime: "18:00", title: "One too many" });
	assert.equal(over.status, 409);
	assert.match(over.data.error, /at most 25/);
	const replace = await admin("PUT", base, { items: Array.from({ length: 26 }, (_, index) => ({ startTime: "18:00", title: `R${index}` })) });
	assert.equal(replace.status, 409);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM itinerary_items").get().n, 25);
});

test("PATCH updates fields partially and keeps coherence; DELETE removes", async () => {
	const { base, admin, DB } = await setup();
	const { data: { item } } = await admin("POST", base, dinner);
	const patched = await admin("PATCH", `${base}/${item.id}`, { title: "Dinner moved", endTime: null, notes: "" });
	assert.equal(patched.status, 200, patched.text);
	assert.equal(patched.data.item.title, "Dinner moved");
	assert.equal(patched.data.item.endTime, null);
	assert.equal(patched.data.item.notes, null);
	assert.equal(patched.data.item.venueName, "Bistro");
	assert.equal((await admin("PATCH", `${base}/${item.id}`, { lat: null })).status, 400, "lat without lon");
	assert.equal((await admin("PATCH", `${base}/${item.id}`, { lat: null, lon: null, venueName: null })).status, 200);
	assert.equal((await admin("PATCH", `${base}/${item.id}`, { endTime: "19:00" })).status, 400, "end equals start");
	assert.equal((await admin("PATCH", `${base}/${item.id}`, { position: 4 })).status, 400);
	assert.equal((await admin("PATCH", `${base}/${missingItem}`, { title: "x" })).status, 404);
	assert.equal((await admin("PATCH", `${base}/nope`, { title: "x" })).status, 400);

	assert.equal((await admin("DELETE", `${base}/${item.id}`)).status, 200);
	assert.equal((await admin("DELETE", `${base}/${item.id}`)).status, 404);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM itinerary_items").get().n, 0);
});

test("reorder requires an exact permutation; replace swaps the whole plan atomically", async () => {
	const { base, admin } = await setup();
	const ids = [];
	for (const title of ["A", "B", "C"]) ids.push((await admin("POST", base, { startTime: "18:00", title })).data.item.id);
	const reordered = await admin("PUT", `${base}/order`, { ids: [ids[2], ids[0], ids[1]] });
	assert.equal(reordered.status, 200, reordered.text);
	assert.deepEqual(reordered.data.items.map((item) => [item.title, item.position]), [["C", 0], ["A", 1], ["B", 2]]);
	assert.equal((await admin("PUT", `${base}/order`, { ids: [ids[0], ids[1]] })).status, 409);
	assert.equal((await admin("PUT", `${base}/order`, { ids: [ids[0], ids[0], ids[1]] })).status, 400);
	assert.equal((await admin("PUT", `${base}/order`, { ids: [ids[0], ids[1], missingItem] })).status, 409);
	assert.equal((await admin("PUT", `${base}/order`, { ids: "nope" })).status, 400);

	const replaced = await admin("PUT", base, { items: [dinner, { startTime: "21:00", title: "Drinks", kind: "drinks" }] });
	assert.equal(replaced.status, 200, replaced.text);
	assert.deepEqual(replaced.data.items.map((item) => [item.title, item.position]), [["Dinner at Bistro", 0], ["Drinks", 1]]);

	// An invalid item anywhere rejects the whole replacement and leaves the plan untouched.
	const invalid = await admin("PUT", base, { items: [dinner, { startTime: "nope", title: "x" }] });
	assert.equal(invalid.status, 400);
	const after = await admin("GET", base);
	assert.equal(after.data.items.length, 2);
	assert.equal((await admin("PUT", base, { items: [null] })).status, 400);
	assert.equal((await admin("PUT", base, { items: [], extra: 1 })).status, 400);
	assert.equal((await admin("PUT", base, { items: [] })).data.items.length, 0);
});

test("other parties' items are never visible or editable", async () => {
	const first = await setup();
	const { data: { item } } = await first.admin("POST", first.base, dinner);
	// A second party with its own organiser, in the same database.
	const created = await call(first.DB, "POST", "/api/parties", { browserId: strangerBrowser, body: { name: "Rival Do", organiserName: "Rita" } });
	const rival = created.data;
	const rivalBase = `/api/parties/${rival.party.id}/itinerary`;
	const rivalAdmin = (method, path, body) => call(first.DB, method, path, { body, browserId: strangerBrowser, adminToken: rival.adminToken });
	assert.deepEqual((await rivalAdmin("GET", rivalBase)).data.items, []);
	assert.equal((await rivalAdmin("PATCH", `${rivalBase}/${item.id}`, { title: "Hijack" })).status, 404);
	assert.equal((await rivalAdmin("DELETE", `${rivalBase}/${item.id}`)).status, 404);
	assert.equal((await rivalAdmin("PUT", `${rivalBase}/order`, { ids: [item.id] })).status, 409);
	await rivalAdmin("PUT", rivalBase, { items: [] });
	assert.equal(first.DB.sqlite.prepare("SELECT title FROM itinerary_items WHERE id = ?").get(item.id).title, "Dinner at Bistro");
	// Rival organiser token does not work on the first party.
	assert.equal((await call(first.DB, "POST", first.base, { browserId: strangerBrowser, adminToken: rival.adminToken, body: dinner })).status, 403);
});

test("deleting a party cascades to its itinerary", async () => {
	const { base, admin, DB, party } = await setup();
	await admin("POST", base, dinner);
	DB.sqlite.prepare("DELETE FROM parties WHERE id = ?").run(party.id);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM itinerary_items").get().n, 0);
});

test("calendar.ics is public, valid iCalendar, and includes the party and each item", async () => {
	const { base, admin, DB, party } = await setup({ areaLabel: "Leeds, UK", areaLat: 53.8, areaLon: -1.55 });
	await admin("POST", base, dinner);
	await admin("POST", base, { startTime: "23:00", endTime: "01:30", title: "Late drinks", kind: "drinks" });
	const response = await call(DB, "GET", `/api/parties/${party.id}/itinerary/calendar.ics`); // no identity at all
	assert.equal(response.status, 200, response.text);
	assert.match(response.headers.get("Content-Type"), /^text\/calendar; charset=utf-8/);
	assert.match(response.headers.get("Content-Disposition"), /^inline; filename="acme-christmas-do\.ics"/);
	const download = await call(DB, "GET", `/api/parties/${party.id}/itinerary/calendar.ics?download=1`);
	assert.equal(download.status, 200);
	assert.match(download.headers.get("Content-Disposition"), /^attachment; filename="acme-christmas-do\.ics"/);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
	const ics = response.text;
	assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
	assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
	for (const line of ics.split("\r\n")) assert.ok(new TextEncoder().encode(line).length <= 75);
	const lines = ics.replace(/\r\n /g, "").split("\r\n");
	assert.equal(lines.filter((line) => line === "BEGIN:VEVENT").length, 3);
	assert.ok(lines.includes(`UID:party-${party.id}@christmasdo.app`));
	assert.ok(lines.includes("DTSTART:20261218T183000"));
	assert.ok(lines.includes("DTEND:20261219T013000"));
	assert.ok(lines.includes("LOCATION:Bistro\\, 1 High St\\, Leeds"));
	assert.ok(lines.includes("GEO:53.800000;-1.550000"));
	assert.ok(lines.includes(`URL:http://localhost/p/${party.id}`));
	assert.ok(lines.some((line) => /^DTSTAMP:\d{8}T\d{6}Z$/.test(line)));
});

test("publicOrigin pins production to https://christmasdo.app and forces https elsewhere except localhost", () => {
	assert.equal(publicOrigin("http://christmasdo.app/api/x"), "https://christmasdo.app");
	assert.equal(publicOrigin("https://www.christmasdo.app/api/x"), "https://christmasdo.app");
	assert.equal(publicOrigin("http://preview.example.workers.dev/api/x"), "https://preview.example.workers.dev");
	assert.equal(publicOrigin("http://localhost:5173/api/x"), "http://localhost:5173");
});

test("calendar.ics returns 409 without a date and 404/400 for bad parties", async () => {
	const { DB, party } = await setup({ eventDate: null });
	const response = await call(DB, "GET", `/api/parties/${party.id}/itinerary/calendar.ics`);
	assert.equal(response.status, 409);
	assert.match(response.data.error, /no date yet/);
	assert.equal((await call(DB, "GET", `/api/parties/${missingParty}/itinerary/calendar.ics`)).status, 404);
	assert.equal((await call(DB, "GET", "/api/parties/nope/itinerary/calendar.ics")).status, 400);
});
