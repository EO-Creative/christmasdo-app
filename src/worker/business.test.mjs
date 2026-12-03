import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { signIn } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const GEOAPIFY_API_KEY = "test-api-key";
const centre = { lat: 53.96, lon: -1.08 };

/** A Geoapify place (Places / Place Details properties). */
function place({ placeId, osmId, name, website, categories = ["catering.pub"], lat = centre.lat, lon = centre.lon, capacity }) {
	return {
		place_id: placeId,
		name,
		lat,
		lon,
		address_line1: name,
		address_line2: "High Street, York",
		categories,
		...(website ? { website } : {}),
		distance: 50,
		datasource: { raw: { osm_type: "n", osm_id: osmId, ...(capacity ? { capacity } : {}) } },
	};
}

const kingsArms = place({ placeId: "51aaa1", osmId: 123, name: "The Kings Arms", website: "https://www.kingsarms.co.uk/menu" });
const pizzeria = place({ placeId: "51bbb2", osmId: 456, name: "Luigi's", categories: ["catering.restaurant.pizza", "catering.restaurant"] });
const places = new Map([kingsArms, pizzeria].map((item) => [item.place_id, item]));

/** Stubs Geoapify (Place Details by id, Places search) for the duration of `action`. */
async function withGeoapify(action, { failDetails = false } = {}) {
	const original = globalThis.fetch;
	const calls = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		calls.push(url);
		if (url.pathname === "/v2/place-details") {
			if (failDetails) return new Response("down", { status: 500 });
			const found = places.get(url.searchParams.get("id"));
			return Response.json({ features: found ? [{ properties: { ...found, feature_type: "details" } }] : [] });
		}
		if (url.pathname === "/v2/places") {
			const categories = url.searchParams.get("categories").split(",");
			const features = [...places.values()]
				.filter((item) => item.categories.some((category) => categories.some((requested) => category === requested || category.startsWith(`${requested}.`))))
				.map((properties) => ({ properties }));
			return Response.json({ features });
		}
		throw new Error(`unexpected fetch ${url}`);
	};
	try {
		return await action(calls);
	} finally {
		globalThis.fetch = original;
	}
}

async function call(DB, method, path, { cookie, body, env = {} } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(cookie ? { Cookie: cookie } : {}),
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	}, { DB, GEOAPIFY_API_KEY, ...env });
	const text = await response.text();
	return { status: response.status, data: text ? JSON.parse(text) : undefined, headers: response.headers };
}

function userId(DB, email) {
	return DB.sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
}

async function makeAdmin(DB, email) {
	const cookie = await signIn(DB, email);
	DB.sqlite.prepare("INSERT INTO user_roles (user_id, role, created_at) VALUES (?, 'site_admin', ?)").run(userId(DB, email), Date.now());
	return cookie;
}

const claimKingsArms = (DB, cookie, extra = {}) => withGeoapify(() => call(DB, "POST", "/api/business/claims", {
	cookie, body: { sourceKey: "osm:node/123", placeId: "51aaa1", ...extra },
}));

async function search(DB, { types = "drinks,food", groupSize = 10, radiusKm = 1 } = {}) {
	return withGeoapify(() => call(DB, "GET", `/api/venues?lat=${centre.lat}&lon=${centre.lon}&types=${types}&groupSize=${groupSize}&radiusKm=${radiusKm}`));
}

/* ----- Claims ----- */

test("a claim is approved automatically when the email domain matches the venue website", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const { status, data } = await claimKingsArms(DB, cookie);
	assert.equal(status, 201);
	assert.equal(data.claim.status, "approved");
	assert.equal(data.claim.method, "email_domain");
	assert.equal(data.venue.role, "owner");
	assert.equal(data.venue.status, "published");
	assert.equal(data.venue.sourceKey, "osm:node/123");
	assert.equal(data.venue.website, "https://www.kingsarms.co.uk/menu");
	assert.equal(data.venue.listing.live, false, "a listing starts inactive");
	assert.equal(JSON.stringify(data).includes("kingsarms.co.uk\""), false);
	assert.equal(JSON.stringify(data).includes("manager@"), false, "no emails in business responses");

	const me = await call(DB, "GET", "/api/business/me", { cookie });
	assert.equal(me.status, 200);
	assert.equal(me.headers.get("Cache-Control"), "no-store");
	assert.equal(me.data.venues.length, 1);
	assert.equal(me.data.isSiteAdmin, false);
});

test("claims from free webmail, lookalike or unrelated domains wait for manual review", async () => {
	for (const email of ["kingsarms@gmail.com", "owner@kingsarms.co.uk.evil.com", "owner@kings-arms.co.uk", "me@co.uk"]) {
		const DB = createTestD1();
		const cookie = await signIn(DB, email);
		const { status, data } = await claimKingsArms(DB, cookie, { note: "I'm the landlord." });
		assert.equal(status, 201, email);
		assert.equal(data.claim.status, "pending", email);
		assert.equal(data.claim.method, "manual", email);
		assert.equal(data.venue, null);
		assert.equal(DB.sqlite.prepare("SELECT status FROM venues").get().status, "draft");
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_managers").get().n, 0);
		// Asking again is refused while the first claim is pending.
		const again = await claimKingsArms(DB, cookie);
		assert.equal(again.status, 409, email);
	}
});

test("claims validate input, trust only fresh map data, and need an account", async () => {
	const DB = createTestD1();
	assert.equal((await claimKingsArms(DB, undefined)).status, 401);
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const bad = await withGeoapify(() => Promise.all([
		call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/abc", placeId: "51aaa1" } }),
		call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/123", placeId: "../x" } }),
		call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/123", placeId: "51aaa1", website: "x" } }),
		call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/123", placeId: "51aaa1", note: "x".repeat(501) } }),
	]));
	assert.deepEqual(bad.map((item) => item.status), [400, 400, 400, 400]);
	// The place id must really be the claimed map place (a client can't pair a real key with its own place).
	const mismatch = await withGeoapify(() => call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/123", placeId: "51bbb2" } }));
	assert.equal(mismatch.status, 400);
	const unknown = await withGeoapify(() => call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/999", placeId: "51ccc9" } }));
	assert.equal(unknown.status, 404);
	const down = await withGeoapify(() => call(DB, "POST", "/api/business/claims", { cookie, body: { sourceKey: "osm:node/123", placeId: "51aaa1" } }), { failDetails: true });
	assert.equal(down.status, 502);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venues").get().n, 0);
});

test("claim and create requests are rate limited per account", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "busy@gmail.com");
	const statuses = [];
	for (let index = 0; index < 11; index += 1) {
		const { status } = await call(DB, "POST", "/api/business/venues", {
			cookie, body: { name: `Venue ${index}`, lat: centre.lat, lon: centre.lon, address: "1 High St", venueType: "drinks", category: "catering.bar" },
		});
		statuses.push(status);
	}
	assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
	assert.equal(statuses[10], 429);
});

test("one owner per venue: a second claimant waits, and an admin may transfer ownership", async () => {
	const DB = createTestD1();
	const first = await signIn(DB, "manager@kingsarms.co.uk");
	assert.equal((await claimKingsArms(DB, first)).data.claim.status, "approved");
	const second = await signIn(DB, "gm@kingsarms.co.uk");
	const pending = await claimKingsArms(DB, second);
	assert.equal(pending.data.claim.status, "pending", "an owned venue is never auto-approved again");

	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const queue = await call(DB, "GET", "/api/admin/queue", { cookie: admin });
	assert.equal(queue.status, 200);
	assert.equal(queue.data.claims.length, 1);
	const claim = queue.data.claims[0];
	assert.equal(claim.id, pending.data.claim.id);
	assert.equal(claim.claimant.email, "gm@kingsarms.co.uk", "site admins see claimant emails");
	assert.equal(claim.venueHasOwner, true);

	const refused = await call(DB, "POST", `/api/admin/claims/${claim.id}/decision`, { cookie: admin, body: { decision: "approve" } });
	assert.equal(refused.status, 409);
	const approved = await call(DB, "POST", `/api/admin/claims/${claim.id}/decision`, { cookie: admin, body: { decision: "approve", transferOwnership: true } });
	assert.equal(approved.status, 200);
	const owners = DB.sqlite.prepare("SELECT user_id FROM venue_managers WHERE role = 'owner'").all();
	assert.deepEqual(owners.map((row) => row.user_id), [userId(DB, "gm@kingsarms.co.uk")]);
	assert.equal(DB.sqlite.prepare("SELECT decided_by_user_id AS d FROM venue_claims WHERE id = ?").get(claim.id).d, userId(DB, "admin@christmasdo.test"));
	const again = await call(DB, "POST", `/api/admin/claims/${claim.id}/decision`, { cookie: admin, body: { decision: "reject" } });
	assert.equal(again.status, 409);
	// The previous owner can no longer edit.
	const venueId = DB.sqlite.prepare("SELECT id FROM venues").get().id;
	assert.equal((await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie: first, body: { description: "Mine" } })).status, 403);
});

test("an admin approves a manual claim on an unowned venue", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "landlord@gmail.com");
	const { data } = await claimKingsArms(DB, cookie);
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const decided = await call(DB, "POST", `/api/admin/claims/${data.claim.id}/decision`, { cookie: admin, body: { decision: "approve" } });
	assert.equal(decided.status, 200);
	const me = await call(DB, "GET", "/api/business/me", { cookie });
	assert.equal(me.data.venues[0].role, "owner");
	assert.equal(me.data.venues[0].status, "published");
	assert.equal(me.data.claims[0].status, "approved");
});

/* ----- Editing ----- */

test("only a venue's managers can read or edit it; ids are validated", async () => {
	const DB = createTestD1();
	const owner = await signIn(DB, "manager@kingsarms.co.uk");
	const { data } = await claimKingsArms(DB, owner);
	const venueId = data.venue.id;
	const stranger = await signIn(DB, "someone@example.net");

	assert.equal((await call(DB, "GET", `/api/business/venues/${venueId}`)).status, 401);
	assert.equal((await call(DB, "GET", `/api/business/venues/${venueId}`, { cookie: stranger })).status, 403);
	assert.equal((await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie: stranger, body: { description: "Hacked" } })).status, 403);
	assert.equal((await call(DB, "GET", "/api/business/venues/not-a-uuid", { cookie: owner })).status, 400);
	assert.equal((await call(DB, "GET", `/api/business/venues/${crypto.randomUUID()}`, { cookie: owner })).status, 404);

	const ok = await call(DB, "PATCH", `/api/business/venues/${venueId}`, {
		cookie: owner,
		body: { description: "Two function rooms.\nPrivate hire welcome.", capacitySeated: 40, capacityStanding: 80, pricePerHeadMinPence: 2500, pricePerHeadMaxPence: 4000, privateHire: true },
	});
	assert.equal(ok.status, 200);
	assert.equal(ok.data.venue.capacityStanding, 80);
	assert.equal(ok.data.venue.privateHire, true);

	const invalid = [
		{ description: "x".repeat(601) },
		{ pricePerHeadMinPence: 5000, pricePerHeadMaxPence: 4000 },
		{ capacitySeated: 0 },
		{ capacitySeated: 12.5 },
		{ venueType: "food" }, // category catering.pub doesn't fit food
		{ category: "catering.bogus" },
		{ website: "javascript:alert(1)" },
		{ phone: "call me" },
		{ privateHire: "yes" },
		{ name: "" },
		{ ownerId: "x" },
		{ status: "published" },
		{ listingStatus: "comped" },
	];
	for (const body of invalid) {
		assert.equal((await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie: owner, body })).status, 400, JSON.stringify(body));
	}
	const changedType = await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie: owner, body: { venueType: "food", category: "catering.restaurant" } });
	assert.equal(changedType.status, 200);
});

test("new venues need admin approval and a live listing before they appear in search", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "owner@newplace.co.uk");
	const created = await call(DB, "POST", "/api/business/venues", {
		cookie,
		body: { name: "The Snug", lat: centre.lat + 0.003, lon: centre.lon, address: "2 Low St, York", venueType: "drinks", category: "catering.bar", capacityStanding: 60 },
	});
	assert.equal(created.status, 201);
	assert.equal(created.data.venue.status, "pending_review");
	assert.equal(created.data.venue.role, "owner");
	const venueId = created.data.venue.id;
	const missing = await call(DB, "POST", "/api/business/venues", { cookie, body: { name: "No location", venueType: "drinks", category: "catering.bar", address: "x" } });
	assert.equal(missing.status, 400);

	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const queue = await call(DB, "GET", "/api/admin/queue", { cookie: admin });
	assert.equal(queue.data.venues.length, 1);
	assert.equal(queue.data.venues[0].creatorEmail, "owner@newplace.co.uk");

	const snug = (results) => results.drinks.find((venue) => venue.tags.name === "The Snug");
	// Comped but not yet approved: hidden.
	await call(DB, "POST", `/api/admin/venues/${venueId}/comp`, { cookie: admin, body: { comped: true } });
	assert.equal(snug((await search(DB)).data.results), undefined);

	const approved = await call(DB, "POST", `/api/admin/venues/${venueId}/review`, { cookie: admin, body: { decision: "approve" } });
	assert.equal(approved.data.venue.status, "published");
	const live = snug((await search(DB)).data.results);
	assert.ok(live, "an approved, comped venue is injected into search");
	assert.equal(live.verified, true);
	assert.equal(live.id, `venue:${venueId}`);
	assert.equal(live.capacityStanding, 60);
	assert.equal(live.sourceKey, undefined);
	assert.ok(live.distance > 300 && live.distance < 400);

	// Not for other types, too small a capacity, or outside the radius.
	assert.equal((await search(DB, { types: "food" })).data.results.drinks.length, 0);
	assert.equal(snug((await search(DB, { groupSize: 61 })).data.results), undefined);
	DB.sqlite.prepare("UPDATE venues SET lat = ? WHERE id = ?").run(centre.lat + 0.02, venueId);
	assert.equal(snug((await search(DB)).data.results), undefined, "2 km away is outside a 1 km search");
	assert.ok(snug((await search(DB, { radiusKm: 5 })).data.results));

	// Un-comping hides it again; rejection hides it; the owner may resubmit.
	await call(DB, "POST", `/api/admin/venues/${venueId}/comp`, { cookie: admin, body: { comped: false } });
	assert.equal(snug((await search(DB, { radiusKm: 5 })).data.results), undefined);
	await call(DB, "POST", `/api/admin/venues/${venueId}/review`, { cookie: admin, body: { decision: "reject" } });
	const resubmitted = await call(DB, "POST", `/api/business/venues/${venueId}/submit`, { cookie });
	assert.equal(resubmitted.data.venue.status, "pending_review");
	assert.equal((await call(DB, "POST", `/api/business/venues/${venueId}/submit`, { cookie })).status, 409);
});

/* ----- Search merge ----- */

test("search results gain profile data only while the listing is live", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const { data } = await claimKingsArms(DB, cookie);
	const venueId = data.venue.id;
	await call(DB, "PATCH", `/api/business/venues/${venueId}`, {
		cookie, body: { description: "Function room upstairs.", capacitySeated: 30, pricePerHeadMinPence: 2000, pricePerHeadMaxPence: 3500, privateHire: true },
	});
	const kings = (response) => response.data.results.drinks.find((venue) => venue.tags.name === "The Kings Arms");

	const inactive = kings(await search(DB));
	assert.equal(inactive.sourceKey, "osm:node/123", "every result carries its source key");
	assert.equal(inactive.verified, undefined, "an inactive listing shows no profile");
	assert.equal(inactive.description, undefined);
	const food = (await search(DB)).data.results.food.find((venue) => venue.tags.name === "Luigi's");
	assert.equal(food.sourceKey, "osm:node/456");

	DB.sqlite.prepare("UPDATE venues SET listing_status = 'active', listing_active_until = ? WHERE id = ?").run(Date.now() + 86_400_000, venueId);
	const active = kings(await search(DB));
	assert.equal(active.verified, true);
	assert.equal(active.venueId, venueId);
	assert.equal(active.description, "Function room upstairs.");
	assert.equal(active.capacitySeated, 30);
	assert.deepEqual(active.pricePerHead, { minPence: 2000, maxPence: 3500 });
	assert.equal(active.privateHire, true);
	assert.equal(active.tags.name, "The Kings Arms", "map fields are unchanged");
	// Exactly once: a matched map venue isn't injected a second time.
	assert.equal((await search(DB)).data.results.drinks.filter((venue) => venue.tags.name === "The Kings Arms").length, 1);

	// Stated capacity below the group size omits the venue, like map capacity does.
	assert.equal(kings(await search(DB, { groupSize: 31 })), undefined);

	DB.sqlite.prepare("UPDATE venues SET listing_active_until = ? WHERE id = ?").run(Date.now() - 60_000, venueId);
	assert.equal(kings(await search(DB)).verified, undefined, "an expired listing shows no profile");
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped', status = 'rejected' WHERE id = ?").run(venueId);
	assert.equal(kings(await search(DB)).verified, undefined, "an unpublished venue shows no profile");
});

test("profile edits show in search immediately even when results are cached", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const { data } = await claimKingsArms(DB, cookie);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(data.venue.id);
	await search(DB);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_cache").get().n, 1);
	await call(DB, "PATCH", `/api/business/venues/${data.venue.id}`, { cookie, body: { description: "Fresh words." } });
	const { data: second } = await search(DB);
	assert.equal(second.results.drinks.find((venue) => venue.verified).description, "Fresh words.");
	assert.equal(DB.sqlite.prepare("SELECT results_json FROM venue_cache").get().results_json.includes("Fresh words"), false, "profiles are never cached");
});

/* ----- Admin ----- */

test("admin endpoints need a signed-in site admin", async () => {
	const DB = createTestD1();
	const user = await signIn(DB, "manager@kingsarms.co.uk");
	const id = crypto.randomUUID();
	const requests = [
		["GET", "/api/admin/queue"], ["GET", "/api/admin/venues"], ["GET", "/api/admin/site-admins"],
		["POST", `/api/admin/claims/${id}/decision`, { decision: "approve" }], ["POST", `/api/admin/venues/${id}/review`, { decision: "approve" }],
		["POST", `/api/admin/venues/${id}/comp`, { comped: true }], ["POST", "/api/admin/site-admins", { email: "manager@kingsarms.co.uk" }],
		["DELETE", `/api/admin/site-admins/${id}`],
	];
	for (const [method, path, body] of requests) {
		assert.equal((await call(DB, method, path, { body })).status, 401, `${method} ${path}`);
		assert.equal((await call(DB, method, path, { cookie: user, body })).status, 403, `${method} ${path}`);
	}
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_roles").get().n, 0);
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	assert.equal((await call(DB, "POST", `/api/admin/venues/${id}/comp`, { cookie: admin, body: { comped: true } })).status, 404);
	assert.equal((await call(DB, "POST", "/api/admin/venues/nope/comp", { cookie: admin, body: { comped: true } })).status, 400);
	assert.equal((await call(DB, "GET", "/api/business/me", { cookie: admin })).data.isSiteAdmin, true);
});

test("site admins grant and revoke the role, never leave zero admins, and every change is audited", async () => {
	const DB = createTestD1();
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const adminId = userId(DB, "admin@christmasdo.test");
	await signIn(DB, "helper@christmasdo.test");
	const helperId = userId(DB, "helper@christmasdo.test");

	assert.equal((await call(DB, "POST", "/api/admin/site-admins", { cookie: admin, body: { email: "nobody@christmasdo.test" } })).status, 404);
	assert.equal((await call(DB, "POST", "/api/admin/site-admins", { cookie: admin, body: { email: "not an email" } })).status, 400);
	const granted = await call(DB, "POST", "/api/admin/site-admins", { cookie: admin, body: { email: " Helper@ChristmasDo.test " } });
	assert.equal(granted.status, 201);
	assert.equal((await call(DB, "POST", "/api/admin/site-admins", { cookie: admin, body: { email: "helper@christmasdo.test" } })).status, 409);

	const list = await call(DB, "GET", "/api/admin/site-admins", { cookie: admin });
	assert.deepEqual(list.data.admins.map((row) => row.email), ["admin@christmasdo.test", "helper@christmasdo.test"]);
	assert.equal(list.data.admins[1].grantedByEmail, "admin@christmasdo.test");
	assert.equal(list.data.audit[0].action, "grant");

	assert.equal((await call(DB, "DELETE", `/api/admin/site-admins/${helperId}`, { cookie: admin })).status, 200);
	assert.equal((await call(DB, "DELETE", `/api/admin/site-admins/${helperId}`, { cookie: admin })).status, 404);
	// The last admin can't remove themselves.
	assert.equal((await call(DB, "DELETE", `/api/admin/site-admins/${adminId}`, { cookie: admin })).status, 409);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_roles").get().n, 1);
	const audit = DB.sqlite.prepare("SELECT action, actor_user_id, target_user_id FROM role_audit ORDER BY created_at, rowid").all().map((row) => ({ ...row }));
	assert.deepEqual(audit, [
		{ action: "grant", actor_user_id: adminId, target_user_id: helperId },
		{ action: "revoke", actor_user_id: adminId, target_user_id: helperId },
	], "the refused revoke wrote no audit row");
});

/* ----- Account deletion ----- */

test("deleting an account cascades its site role, refusing the last admin", async () => {
	const DB = createTestD1();
	const first = await makeAdmin(DB, "admin@christmasdo.test");
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: first })).status, 409);
	const second = await makeAdmin(DB, "second@christmasdo.test");
	const secondId = userId(DB, "second@christmasdo.test");
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: second })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM user_roles WHERE user_id = ?").get(secondId).n, 0);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM role_audit WHERE action = 'account_deleted'").get().n, 1);
});

test("deleting an account releases its venues and is refused while a paid listing runs", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const claimed = (await claimKingsArms(DB, cookie)).data.venue.id;
	const created = (await call(DB, "POST", "/api/business/venues", {
		cookie, body: { name: "Pop-up", lat: centre.lat, lon: centre.lon, address: "3 High St", venueType: "drinks", category: "catering.bar" },
	})).data.venue.id;
	const pendingCookie = await signIn(DB, "hopeful@gmail.com");
	await claimKingsArms(DB, pendingCookie);

	DB.sqlite.prepare("UPDATE venues SET listing_status = 'active', listing_active_until = ? WHERE id = ?").run(Date.now() + 86_400_000, claimed);
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie })).status, 409);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'inactive' WHERE id = ?").run(claimed);

	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venues WHERE id = ?").get(created).n, 0, "an unpublished venue only they managed is deleted");
	assert.equal(DB.sqlite.prepare("SELECT status FROM venues WHERE id = ?").get(claimed).status, "published", "a published venue stays");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_managers").get().n, 0);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_claims WHERE status = 'pending'").get().n, 1, "other people's claims stay");

	// A claimant deleting their account takes their claims with them.
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: pendingCookie })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_claims").get().n, 0);
});
