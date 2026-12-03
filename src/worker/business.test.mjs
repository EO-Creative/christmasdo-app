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
async function withGeoapify(action, { failDetails = false, failPlaces = false } = {}) {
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
			if (failPlaces) return new Response("down", { status: 500 });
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

/** A site admin's first publish review (direct SQL; the admin endpoint is tested separately). */
function publish(DB, venueId) {
	DB.sqlite.prepare("UPDATE venues SET status = 'published', reviewed_at = ?, review_reason = NULL, changed_since_review = 0 WHERE id = ?").run(Date.now(), venueId);
}

const claimKingsArms = (DB, cookie, extra = {}) => withGeoapify(() => call(DB, "POST", "/api/business/claims", {
	cookie, body: { sourceKey: "osm:node/123", placeId: "51aaa1", ...extra },
}));

async function search(DB, { types = "drinks,food", groupSize = 10, radiusKm = 1 } = {}) {
	return withGeoapify(() => call(DB, "GET", `/api/venues?lat=${centre.lat}&lon=${centre.lon}&types=${types}&groupSize=${groupSize}&radiusKm=${radiusKm}`));
}

/* ----- Claims ----- */

test("an email-domain match makes the claimant owner at once, but publishing waits for a site admin", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const { status, data } = await claimKingsArms(DB, cookie);
	assert.equal(status, 201);
	assert.equal(data.claim.status, "approved");
	assert.equal(data.claim.method, "email_domain");
	assert.equal(data.venue.role, "owner");
	assert.equal(data.venue.status, "pending_review", "never published automatically");
	assert.deepEqual(data.venue.review, { reason: "domain_match", reviewedAt: null, changedSinceReview: false });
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
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(venueId);
	const kingsFirst = (await search(DB)).data.results.drinks.find((venue) => venue.tags.name === "The Kings Arms");
	assert.equal(kingsFirst.verified, undefined, "comped but not yet reviewed: hidden");
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'inactive' WHERE id = ?").run(venueId);
	publish(DB, venueId);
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
	publish(DB, data.venue.id);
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
	publish(DB, claimed);
	const created = (await call(DB, "POST", "/api/business/venues", {
		cookie, body: { name: "Pop-up", lat: centre.lat, lon: centre.lon, address: "3 High St", venueType: "drinks", category: "catering.bar" },
	})).data.venue.id;
	const pendingCookie = await signIn(DB, "hopeful@gmail.com");
	await claimKingsArms(DB, pendingCookie);

	DB.sqlite.prepare("UPDATE venues SET listing_status = 'active', listing_active_until = ? WHERE id = ?").run(Date.now() + 86_400_000, claimed);
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie })).status, 409);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(claimed);

	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venues WHERE id = ?").get(created).n, 0, "an unpublished venue only they managed is deleted");
	const orphan = DB.sqlite.prepare("SELECT status, review_reason, listing_status FROM venues WHERE id = ?").get(claimed);
	assert.deepEqual({ ...orphan }, { status: "pending_review", review_reason: "orphaned", listing_status: "inactive" },
		"an ownerless venue stays but leaves search and loses its comp until an admin assigns an owner");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_managers").get().n, 0);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_claims WHERE status = 'pending'").get().n, 1, "other people's claims stay");

	// A claimant deleting their account takes their claims with them.
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: pendingCookie })).status, 200);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_claims").get().n, 0);
});

/* ----- Review fixes ----- */

test("a website domain shared with another venue never grants ownership automatically", async () => {
	// Another map place nearby uses the same website (a group site).
	const sibling = place({ placeId: "51ddd4", osmId: 789, name: "Kings Arms Annexe", website: "https://kingsarms.co.uk/annexe", lat: centre.lat + 0.01 });
	places.set(sibling.place_id, sibling);
	try {
		const DB = createTestD1();
		const cookie = await signIn(DB, "manager@kingsarms.co.uk");
		const { data } = await claimKingsArms(DB, cookie);
		assert.equal(data.claim.status, "pending");
		assert.equal(data.claim.method, "manual");
	} finally {
		places.delete(sibling.place_id);
	}

	// A venue we already know of (e.g. a created one) uses the domain.
	const DB = createTestD1();
	const other = await signIn(DB, "someone@gmail.com");
	await call(DB, "POST", "/api/business/venues", {
		cookie: other, body: { name: "Kings Arms Pop-up", lat: centre.lat, lon: centre.lon, address: "9 High St", venueType: "drinks", category: "catering.bar", website: "kingsarms.co.uk" },
	});
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	assert.equal((await claimKingsArms(DB, cookie)).data.claim.status, "pending");

	// The nearby-places check fails closed.
	const DB2 = createTestD1();
	const cookie2 = await signIn(DB2, "manager@kingsarms.co.uk");
	const failed = await withGeoapify(() => call(DB2, "POST", "/api/business/claims", { cookie: cookie2, body: { sourceKey: "osm:node/123", placeId: "51aaa1" } }), { failPlaces: true });
	assert.equal(failed.data.claim.status, "pending");
});

test("first publish review: admins see why a venue is queued; name/website changes need re-review", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const venueId = (await claimKingsArms(DB, cookie)).data.venue.id;
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	let queue = await call(DB, "GET", "/api/admin/queue", { cookie: admin });
	assert.equal(queue.data.venues[0].venue.review.reason, "domain_match");

	const approved = await call(DB, "POST", `/api/admin/venues/${venueId}/review`, { cookie: admin, body: { decision: "approve" } });
	assert.equal(approved.data.venue.status, "published");
	assert.ok(approved.data.venue.review.reviewedAt);
	await call(DB, "POST", `/api/admin/venues/${venueId}/comp`, { cookie: admin, body: { comped: true } });

	// Other edits stay live but are flagged for admins.
	const edited = await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie, body: { description: "New menu." } });
	assert.equal(edited.data.venue.status, "published");
	assert.equal(edited.data.venue.review.changedSinceReview, true);
	assert.equal((await search(DB)).data.results.drinks.find((venue) => venue.verified).description, "New menu.");

	// A new name goes back to review and leaves search until approved.
	const renamed = await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie, body: { name: "The Kings Arms & Kitchen" } });
	assert.equal(renamed.data.venue.status, "pending_review");
	assert.equal(renamed.data.venue.review.reason, "changed");
	assert.equal((await search(DB)).data.results.drinks.some((venue) => venue.verified), false);
	queue = await call(DB, "GET", "/api/admin/queue", { cookie: admin });
	assert.equal(queue.data.venues[0].venue.review.reason, "changed");
	await call(DB, "POST", `/api/admin/venues/${venueId}/review`, { cookie: admin, body: { decision: "approve" } });
	const website = await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie, body: { website: "https://kingsarms-new.co.uk" } });
	assert.equal(website.data.venue.status, "pending_review", "a website change needs review too");
	assert.equal(DB.sqlite.prepare("SELECT website_domain FROM venues WHERE id = ?").get(venueId).website_domain, "kingsarms-new.co.uk");
	// Unchanged name/website on a pending venue doesn't clear the review.
	const same = await call(DB, "PATCH", `/api/business/venues/${venueId}`, { cookie, body: { name: "The Kings Arms & Kitchen" } });
	assert.equal(same.data.venue.status, "pending_review");
});

test("claim decisions are single-use and respect the per-account venue limit", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "landlord@gmail.com");
	const claimId = (await claimKingsArms(DB, cookie)).data.claim.id;
	const userId_ = userId(DB, "landlord@gmail.com");
	const now = Date.now();
	for (let index = 0; index < 20; index += 1) {
		const id = crypto.randomUUID();
		DB.sqlite.prepare("INSERT INTO venues (id, name, lat, lon, venue_type, category, status, created_at, updated_at) VALUES (?, ?, 0, 0, 'drinks', 'catering.pub', 'published', ?, ?)").run(id, `V${index}`, now, now);
		DB.sqlite.prepare("INSERT INTO venue_managers (venue_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(id, userId_, now);
	}
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const limited = await call(DB, "POST", `/api/admin/claims/${claimId}/decision`, { cookie: admin, body: { decision: "approve" } });
	assert.equal(limited.status, 409);
	const ok = await call(DB, "POST", `/api/admin/claims/${claimId}/decision`, { cookie: admin, body: { decision: "approve", overrideLimit: true } });
	assert.equal(ok.status, 200);
	const venue = DB.sqlite.prepare("SELECT status, reviewed_at FROM venues WHERE source_key = 'osm:node/123'").get();
	assert.equal(venue.status, "published", "an admin-approved claim is the first publish review");
	assert.ok(venue.reviewed_at);
	for (const decision of ["approve", "reject"]) {
		assert.equal((await call(DB, "POST", `/api/admin/claims/${claimId}/decision`, { cookie: admin, body: { decision, overrideLimit: true } })).status, 409);
	}
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_managers WHERE role = 'owner' AND venue_id = (SELECT id FROM venues WHERE source_key = 'osm:node/123')").get().n, 1);
});

test("site admins can assign an owner to any venue by email", async () => {
	const DB = createTestD1();
	const first = await signIn(DB, "manager@kingsarms.co.uk");
	const venueId = (await claimKingsArms(DB, first)).data.venue.id;
	await signIn(DB, "new-landlord@gmail.com");
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	assert.equal((await call(DB, "POST", `/api/admin/venues/${venueId}/owner`, { cookie: admin, body: { email: "nobody@example.net" } })).status, 404);
	assert.equal((await call(DB, "POST", `/api/admin/venues/${venueId}/owner`, { cookie: first, body: { email: "new-landlord@gmail.com" } })).status, 403);
	const assigned = await call(DB, "POST", `/api/admin/venues/${venueId}/owner`, { cookie: admin, body: { email: "New-Landlord@gmail.com" } });
	assert.equal(assigned.status, 200);
	const owners = DB.sqlite.prepare("SELECT user_id FROM venue_managers WHERE venue_id = ? AND role = 'owner'").all(venueId);
	assert.deepEqual(owners.map((row) => row.user_id), [userId(DB, "new-landlord@gmail.com")]);
	assert.equal(DB.sqlite.prepare("SELECT method FROM venue_claims WHERE venue_id = ? ORDER BY created_at DESC, rowid DESC").get(venueId).method, "admin_assigned");
	assert.equal((await call(DB, "POST", `/api/admin/venues/${venueId}/owner`, { cookie: admin, body: { email: "new-landlord@gmail.com" } })).status, 409);
});

test("shared searches never store client-claimed profile data and show current live profiles", async () => {
	const DB = createTestD1();
	const forged = {
		id: "51bbb2", sourceKey: "osm:node/456", type: "node", lat: centre.lat, lon: centre.lon, distance: 10, address: "", category: "restaurant",
		tags: { name: "Luigi's" }, verified: true, venueId: crypto.randomUUID(), description: "Best in town!", capacitySeated: 999,
		pricePerHead: { minPence: 1, maxPence: 2 }, privateHire: true,
	};
	const snapshot = {
		location: { label: "York", lat: centre.lat, lon: centre.lon }, groupSize: 10, radiusKm: 1, types: ["food", "drinks"],
		results: { activities: [], food: [forged], drinks: [] },
	};
	const saved = await call(DB, "POST", "/api/searches", { body: snapshot });
	assert.equal(saved.status, 201);
	const stored = DB.sqlite.prepare("SELECT search_json FROM searches").get().search_json;
	assert.equal(stored.includes("Best in town"), false);
	assert.equal(stored.includes("verified"), false);

	// Shortlist additions are stripped too.
	const kingsEntry = { ...forged, id: "51aaa1", sourceKey: "osm:node/123", tags: { name: "The Kings Arms" } };
	const added = await call(DB, "POST", `/api/searches/${saved.data.id}/shortlist`, {
		body: { venueId: "51aaa1", action: "add", entries: [{ type: "drinks", venue: kingsEntry }] },
	});
	assert.equal(added.status, 200);
	assert.equal(DB.sqlite.prepare("SELECT search_json FROM searches").get().search_json.includes("Best in town"), false);

	let read = await call(DB, "GET", `/api/searches/${saved.data.id}`);
	assert.equal(read.status, 200);
	assert.equal(read.data.snapshot.results.food[0].verified, undefined);
	assert.equal(read.data.snapshot.results.drinks[0].verified, undefined);

	// A live profile appears on read, and disappears when the listing lapses.
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const venueId = (await claimKingsArms(DB, cookie)).data.venue.id;
	publish(DB, venueId);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped', description = 'Real words.' WHERE id = ?").run(venueId);
	read = await call(DB, "GET", `/api/searches/${saved.data.id}`);
	assert.equal(read.data.snapshot.results.drinks[0].verified, true);
	assert.equal(read.data.snapshot.results.drinks[0].description, "Real words.");
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'inactive' WHERE id = ?").run(venueId);
	read = await call(DB, "GET", `/api/searches/${saved.data.id}`);
	assert.equal(read.data.snapshot.results.drinks[0].verified, undefined);
});

test("the claim page reads the venue's name from map data, not the link", async () => {
	const DB = createTestD1();
	assert.equal((await withGeoapify(() => call(DB, "GET", "/api/business/places/51aaa1?sourceKey=osm:node/123"))).status, 401);
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const found = await withGeoapify(() => call(DB, "GET", "/api/business/places/51aaa1?sourceKey=osm:node/123", { cookie }));
	assert.equal(found.status, 200);
	assert.equal(found.data.place.name, "The Kings Arms");
	assert.equal((await withGeoapify(() => call(DB, "GET", "/api/business/places/51aaa1?sourceKey=osm:node/456", { cookie }))).status, 404);
	assert.equal((await withGeoapify(() => call(DB, "GET", "/api/business/places/51aaa1?sourceKey=bad", { cookie }))).status, 400);
});

test("account deletion guards are atomic and the audit row only exists when the account went", async () => {
	const DB = createTestD1();
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	const adminId = userId(DB, "admin@christmasdo.test");
	// Simulate a race: the role check passes (two admins) but the other admin is gone by the batch.
	const other = await makeAdmin(DB, "other@christmasdo.test");
	const otherId = userId(DB, "other@christmasdo.test");
	const original = DB.batch.bind(DB);
	DB.batch = async (statements) => {
		DB.sqlite.prepare("DELETE FROM user_roles WHERE user_id = ?").run(otherId);
		DB.batch = original;
		return original(statements);
	};
	const refused = await call(DB, "DELETE", "/api/auth/me", { cookie: admin });
	assert.equal(refused.status, 409);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(adminId).n, 1);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM role_audit").get().n, 0, "no audit row for a refused deletion");
	assert.ok(other);
});

/* ----- Re-review fixes ----- */

test("a forged snapshot entry with a real source key shows the trusted profile's identity, not its own", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const venueId = (await claimKingsArms(DB, cookie)).data.venue.id;
	publish(DB, venueId);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped', phone = '01904 000000' WHERE id = ?").run(venueId);
	const forged = {
		id: "51aaa1", sourceKey: "osm:node/123", type: "node", lat: 1, lon: 1, distance: 1, address: "Scam Street", category: "pub",
		tags: { name: "Totally The Kings Arms", website: "https://evil.example.net", phone: "+44 7000 666666", price: "Free beer", capacity: "9999", "addr:street": "Scam Street" },
	};
	const snapshot = {
		location: { label: "York", lat: centre.lat, lon: centre.lon }, groupSize: 10, radiusKm: 1, types: ["drinks"],
		results: { activities: [], food: [], drinks: [forged] },
	};
	const saved = await call(DB, "POST", "/api/searches", { body: snapshot });
	const read = await call(DB, "GET", `/api/searches/${saved.data.id}`);
	const venue = read.data.snapshot.results.drinks[0];
	assert.equal(venue.verified, true);
	assert.equal(venue.tags.name, "The Kings Arms");
	assert.equal(venue.tags.website, "https://www.kingsarms.co.uk/menu");
	assert.equal(venue.tags.phone, "01904 000000");
	assert.equal(venue.tags.price, undefined);
	assert.equal(venue.tags.capacity, undefined);
	assert.equal(venue.tags["addr:street"], undefined);
	assert.equal(venue.address, "The Kings Arms, High Street, York");
	assert.deepEqual([venue.lat, venue.lon], [centre.lat, centre.lon]);
	assert.ok(venue.distance < 1, "distance is recomputed from the snapshot's centre");
	assert.equal(venue.id, "51aaa1", "the shortlist id is kept");
});

test("large shared searches stay under D1's 100-parameter limit", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "manager@kingsarms.co.uk");
	const venueId = (await claimKingsArms(DB, cookie)).data.venue.id;
	publish(DB, venueId);
	DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(venueId);
	const filler = (index) => ({
		id: `51f${index}`, sourceKey: `osm:node/${1000 + index}`, type: "node", lat: centre.lat, lon: centre.lon, distance: 5, address: "", category: "pub",
		tags: { name: `Pub ${index}` },
	});
	const drinks = [...Array.from({ length: 150 }, (_, index) => filler(index)), { ...filler(999), id: "51aaa1", sourceKey: "osm:node/123", tags: { name: "x" } }];
	const food = Array.from({ length: 150 }, (_, index) => ({ ...filler(index + 200), id: `venue:${crypto.randomUUID()}`, sourceKey: undefined }));
	const saved = await call(DB, "POST", "/api/searches", {
		body: { location: { label: "York", lat: centre.lat, lon: centre.lon }, groupSize: 10, radiusKm: 1, types: ["food", "drinks"], results: { activities: [], food, drinks } },
	});
	assert.equal(saved.status, 201);
	const read = await call(DB, "GET", `/api/searches/${saved.data.id}`);
	assert.equal(read.data.snapshot.results.drinks.find((venue) => venue.verified)?.tags.name, "The Kings Arms");
});

test("the test D1 adapter refuses more than 100 bound parameters, like D1", () => {
	const DB = createTestD1();
	assert.throws(() => DB.prepare("SELECT 1").bind(...Array(101).fill(1)), /too many SQL variables/);
	assert.doesNotThrow(() => DB.prepare("SELECT 1").bind(...Array(100).fill(1)));
});

test("gaining ownership of a published venue sends it back to review", async () => {
	const DB = createTestD1();
	const admin = await makeAdmin(DB, "admin@christmasdo.test");
	// An ownerless published venue (its owner left), claimed again by email domain.
	const first = await signIn(DB, "landlord@gmail.com");
	const claimId = (await claimKingsArms(DB, first)).data.claim.id;
	await call(DB, "POST", `/api/admin/claims/${claimId}/decision`, { cookie: admin, body: { decision: "approve" } });
	const venueId = DB.sqlite.prepare("SELECT id FROM venues").get().id;
	assert.equal(DB.sqlite.prepare("SELECT status FROM venues").get().status, "published");
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: first })).status, 200);
	publish(DB, venueId); // an admin re-published it while ownerless
	const domain = await signIn(DB, "manager@kingsarms.co.uk");
	const claimed = await claimKingsArms(DB, domain);
	assert.equal(claimed.data.claim.status, "approved");
	assert.equal(claimed.data.venue.status, "pending_review");
	assert.equal(claimed.data.venue.review.reason, "domain_match");

	// An admin assigning a new owner to a published venue.
	publish(DB, venueId);
	await signIn(DB, "successor@gmail.com");
	const assigned = await call(DB, "POST", `/api/admin/venues/${venueId}/owner`, { cookie: admin, body: { email: "successor@gmail.com" } });
	assert.equal(assigned.data.venue.status, "pending_review");
	assert.equal(assigned.data.venue.review.reason, "new_owner");

	// Approving a transfer claim on a published venue.
	publish(DB, venueId);
	const third = await signIn(DB, "third@gmail.com");
	const transferClaim = (await claimKingsArms(DB, third)).data.claim.id;
	await call(DB, "POST", `/api/admin/claims/${transferClaim}/decision`, { cookie: admin, body: { decision: "approve", transferOwnership: true } });
	assert.deepEqual({ ...DB.sqlite.prepare("SELECT status, review_reason FROM venues").get() }, { status: "pending_review", review_reason: "new_owner" });
});

test("only the deletion guard's own failure becomes the friendly 409", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "plain@christmasdo.test");
	const original = DB.batch.bind(DB);
	DB.batch = async () => {
		DB.batch = original;
		throw new Error("D1_ERROR: CHECK constraint failed: something else");
	};
	const response = await call(DB, "DELETE", "/api/auth/me", { cookie });
	assert.equal(response.status, 500, "an unrelated CHECK failure is not reported as the last-admin rule");
});
