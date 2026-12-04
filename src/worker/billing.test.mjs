import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import app from "./index.ts";
import { clearListingPriceCache, entitledUntil, LISTING_GRACE_MS, LISTING_PRICE_LOOKUP_KEY } from "./lib/billing.ts";
import { verifyStripeSignature, stripeSignature, encodeStripeForm } from "./lib/stripe.ts";
import { isVenueLive } from "./lib/venues.ts";
import { signIn } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";
import {
	fakeStripe, postWebhook, signatureHeader, stripeEvent, STRIPE_ENV, STRIPE_WEBHOOK_SECRET,
} from "./test-support/stripe.mjs";

const DAY = 24 * 60 * 60 * 1000;
const encoder = new TextEncoder();

beforeEach(() => clearListingPriceCache());

async function call(DB, method, path, { cookie, body, env = STRIPE_ENV, headers = {} } = {}) {
	const response = await app.request(path, {
		method,
		headers: {
			...(body !== undefined ? { "Content-Type": "application/json" } : {}),
			...(cookie ? { Cookie: cookie } : {}),
			...headers,
		},
		...(body !== undefined ? { body: JSON.stringify(body) } : {}),
	}, { DB, ...env });
	const text = await response.text();
	return { status: response.status, data: text ? JSON.parse(text) : undefined, headers: response.headers };
}

function userId(DB, email) {
	return DB.sqlite.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
}

/** A venue row (published unless said otherwise) owned by `ownerEmail`. */
function insertVenue(DB, { ownerEmail, status = "published", listing = "inactive", name = "The Kings Arms", createdBy = null, reviewedAt = Date.now() } = {}) {
	const id = crypto.randomUUID();
	const now = Date.now();
	DB.sqlite.prepare(`INSERT INTO venues (id, name, lat, lon, venue_type, category, status, listing_status, created_by_user_id, reviewed_at, created_at, updated_at)
		VALUES (?, ?, 53.96, -1.08, 'drinks', 'catering.pub', ?, ?, ?, ?, ?, ?)`).run(id, name, status, listing, createdBy, reviewedAt, now, now);
	if (ownerEmail) addManager(DB, id, ownerEmail, "owner");
	return id;
}

function addManager(DB, venueId, email, role = "manager") {
	DB.sqlite.prepare("INSERT INTO venue_managers (venue_id, user_id, role, created_at) VALUES (?, ?, ?, ?)").run(venueId, userId(DB, email), role, Date.now());
}

function venue(DB, id) {
	return { ...DB.sqlite.prepare("SELECT status, listing_status, listing_active_until FROM venues WHERE id = ?").get(id) };
}

/** Signed-in owner of a published venue, with a completed listing checkout. */
async function subscribedVenue(DB, stripe, { email = "owner@kingsarms.co.uk", completeOptions } = {}) {
	const cookie = await signIn(DB, email);
	const venueId = insertVenue(DB, { ownerEmail: email });
	const checkout = await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie });
	assert.equal(checkout.status, 200, JSON.stringify(checkout.data));
	const session = [...stripe.state.sessions.values()].at(-1);
	const subscription = stripe.complete(session.id, completeOptions);
	const delivered = await postWebhook(DB, stripeEvent("checkout.session.completed", session));
	assert.equal(delivered.status, 200, JSON.stringify(delivered.data));
	return { cookie, venueId, session, subscription };
}

/* ----- Signature verification ----- */

test("webhook signatures: valid, wrong secret, stale, multiple v1, tampered body", async () => {
	const payload = '{"id":"evt_1","type":"invoice.paid"}';
	const bytes = encoder.encode(payload);
	const now = Math.floor(Date.now() / 1000);
	assert.equal(await verifyStripeSignature(signatureHeader(payload, { timestamp: now }), bytes, STRIPE_WEBHOOK_SECRET, now), true);
	// Matches Node's HMAC exactly.
	assert.equal(`v1=${await stripeSignature(STRIPE_WEBHOOK_SECRET, now, bytes)}`, signatureHeader(payload, { timestamp: now }).split(",")[1]);

	assert.equal(await verifyStripeSignature(signatureHeader(payload, { secret: "whsec_other" }), bytes, STRIPE_WEBHOOK_SECRET), false, "wrong secret");
	assert.equal(await verifyStripeSignature(signatureHeader(payload, { timestamp: now - 301 }), bytes, STRIPE_WEBHOOK_SECRET, now), false, "stale");
	assert.equal(await verifyStripeSignature(signatureHeader(payload, { timestamp: now + 301 }), bytes, STRIPE_WEBHOOK_SECRET, now), false, "future");
	assert.equal(await verifyStripeSignature(signatureHeader(payload, { timestamp: now - 299 }), bytes, STRIPE_WEBHOOK_SECRET, now), true, "inside tolerance");
	assert.equal(await verifyStripeSignature(signatureHeader(payload), encoder.encode(payload.replace("paid", "PAID")), STRIPE_WEBHOOK_SECRET), false, "tampered");

	// Several v1 signatures (secret roll): any match is enough, in any position.
	const rolled = signatureHeader(payload, { timestamp: now, extra: [`v1=${"0".repeat(64)}`, "v0=abc"] });
	assert.equal(await verifyStripeSignature(rolled, bytes, STRIPE_WEBHOOK_SECRET, now), true);
	const valid = signatureHeader(payload, { timestamp: now }).split(",")[1];
	assert.equal(await verifyStripeSignature(`t=${now},${valid},v1=${"f".repeat(64)}`, bytes, STRIPE_WEBHOOK_SECRET, now), true);
	assert.equal(await verifyStripeSignature(`t=${now},v1=${"0".repeat(64)},v1=${"1".repeat(64)}`, bytes, STRIPE_WEBHOOK_SECRET, now), false);

	// Malformed headers.
	for (const header of [undefined, "", `v1=${valid.slice(3)}`, `t=${now}`, `t=abc,${valid}`, `t=${now},v0=${valid.slice(3)}`]) {
		assert.equal(await verifyStripeSignature(header, bytes, STRIPE_WEBHOOK_SECRET, now), false, String(header));
	}
});

test("form encoding uses Stripe's bracket syntax", () => {
	assert.equal(encodeStripeForm({ mode: "subscription", line_items: [{ price: "price_1", quantity: 1 }], metadata: { a: "x y" }, skip: undefined }),
		"mode=subscription&line_items%5B0%5D%5Bprice%5D=price_1&line_items%5B0%5D%5Bquantity%5D=1&metadata%5Ba%5D=x%20y");
});

test("webhook endpoint: 503 unconfigured, 400 bad signature or tampered body, 200 for unknown events", async () => {
	const DB = createTestD1();
	const event = stripeEvent("customer.created", { id: "cus_x" });
	assert.equal((await postWebhook(DB, event, { env: {} })).status, 503);
	assert.equal((await postWebhook(DB, event, { env: { STRIPE_SECRET_KEY: "sk_test_x" } })).status, 503, "both secrets are required");
	assert.equal((await postWebhook(DB, event, { header: signatureHeader(JSON.stringify(event), { secret: "whsec_wrong" }) })).status, 400);
	assert.equal((await postWebhook(DB, event, { header: signatureHeader(JSON.stringify(event), { timestamp: Math.floor(Date.now() / 1000) - 600 }) })).status, 400);
	const payload = JSON.stringify(event);
	assert.equal((await postWebhook(DB, event, { header: signatureHeader(payload), payload: payload.replace("customer.created", "invoice.paid") })).status, 400);
	const ok = await postWebhook(DB, event);
	assert.equal(ok.status, 200);
	assert.equal(ok.data.result, "ignored");
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM stripe_events").get().n, 1);
});

/* ----- CSRF exemption ----- */

test("CSRF: only POST /api/stripe/webhook is exempt", async () => {
	const DB = createTestD1();
	const crossSite = { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site", "Content-Type": "text/plain" };
	const post = (path) => app.request(path, { method: "POST", headers: crossSite, body: "{}" }, { DB, ...STRIPE_ENV });
	// The webhook reaches its handler (and fails the signature check), whatever Origin/Content-Type say.
	const webhook = await post("/api/stripe/webhook");
	assert.equal(webhook.status, 400);
	assert.deepEqual(await webhook.json(), { error: "Invalid signature." });
	// Everything else is still checked: lookalike paths, other billing routes, other APIs.
	for (const path of ["/api/stripe/webhook/", "/api/stripe/webhooks", "/api/stripe/webhook/x", "/api/stripe/other", "/api/billing/portal",
		"/api/billing/checkouts/sync", "/api/auth/sign-out", "/api/parties"]) {
		assert.equal((await post(path)).status, 403, path);
	}
	// Same-origin but a non-JSON body is still refused elsewhere.
	const textBody = await app.request("/api/billing/portal", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }, { DB, ...STRIPE_ENV });
	assert.equal(textBody.status, 415);
});

/* ----- Checkout ----- */

test("checkout: authz, not configured, one subscription per venue, Stripe parameters", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const stranger = await signIn(DB, "stranger@example.com");
		const venueId = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk", status: "pending_review", reviewedAt: null });
		const path = `/api/billing/venues/${venueId}/checkout`;

		assert.equal((await call(DB, "POST", path)).status, 401, "signed out");
		assert.equal((await call(DB, "POST", path, { cookie: stranger })).status, 403, "not a manager");
		assert.equal((await call(DB, "POST", "/api/billing/venues/not-a-uuid/checkout", { cookie })).status, 400);
		assert.equal((await call(DB, "POST", `/api/billing/venues/${crypto.randomUUID()}/checkout`, { cookie })).status, 404);
		const off = await call(DB, "POST", path, { cookie, env: {} });
		assert.equal(off.status, 503);
		assert.match(off.data.error, /Billing isn't set up yet/);
		assert.equal(stripe.state.calls.length, 0);

		// A venue still in review can subscribe (it shows once published).
		const started = await call(DB, "POST", path, { cookie });
		assert.equal(started.status, 200, JSON.stringify(started.data));
		assert.match(started.data.url, /^https:\/\/checkout\.stripe\.com\//);
		assert.equal(started.headers.get("Cache-Control"), "no-store");

		const [priceLookup] = stripe.callsTo("GET", "/prices");
		assert.deepEqual(Object.values(priceLookup.body.lookup_keys), [LISTING_PRICE_LOOKUP_KEY]);
		const [priceCreate] = stripe.callsTo("POST", "/prices");
		assert.deepEqual({ ...priceCreate.body, product_data: { ...priceCreate.body.product_data } }, {
			currency: "gbp", unit_amount: "1000", recurring: { interval: "month" }, lookup_key: LISTING_PRICE_LOOKUP_KEY,
			product_data: { name: "Christmas Do venue listing" }, metadata: { app: "christmasdo" },
		});
		assert.ok(priceCreate.idempotencyKey);
		const [customerCreate] = stripe.callsTo("POST", "/customers");
		assert.equal(customerCreate.body.email, "owner@kingsarms.co.uk");
		assert.ok(customerCreate.idempotencyKey);
		const [sessionCreate] = stripe.callsTo("POST", "/checkout/sessions");
		const checkoutRow = DB.sqlite.prepare("SELECT * FROM billing_checkouts").get();
		assert.equal(sessionCreate.idempotencyKey, `checkout-${checkoutRow.id}`);
		assert.equal(sessionCreate.body.mode, "subscription");
		assert.deepEqual({ ...sessionCreate.body.line_items["0"] }, { price: stripe.state.prices[0].id, quantity: "1" });
		assert.equal(sessionCreate.body.customer, customerCreate && [...stripe.state.customers.keys()][0]);
		assert.equal(sessionCreate.body.client_reference_id, checkoutRow.id);
		assert.equal(sessionCreate.body.success_url, `http://localhost/business/venues/${venueId}?billing=success&session_id={CHECKOUT_SESSION_ID}`);
		assert.equal(sessionCreate.body.cancel_url, `http://localhost/business/venues/${venueId}?billing=cancelled`);
		assert.deepEqual({ ...sessionCreate.body.subscription_data.metadata }, { venue_id: venueId, user_id: userId(DB, "owner@kingsarms.co.uk"), checkout_id: checkoutRow.id });
		assert.ok(Number(sessionCreate.body.expires_at) >= Math.floor(Date.now() / 1000) + 30 * 60);
		assert.equal(checkoutRow.status, "open");
		assert.equal(checkoutRow.livemode, 0);

		// Clicking again reuses the open session; another manager is told someone is paying already.
		const again = await call(DB, "POST", path, { cookie });
		assert.equal(again.data.url, started.data.url);
		assert.equal(stripe.callsTo("POST", "/checkout/sessions").length, 1);
		const colleague = await signIn(DB, "colleague@kingsarms.co.uk");
		addManager(DB, venueId, "colleague@kingsarms.co.uk");
		assert.equal((await call(DB, "POST", path, { cookie: colleague })).status, 409);

		// After payment the venue has a subscription: no second one, by anyone.
		const session = [...stripe.state.sessions.values()][0];
		stripe.complete(session.id);
		assert.equal((await postWebhook(DB, stripeEvent("checkout.session.completed", session))).status, 200);
		const second = await call(DB, "POST", path, { cookie: colleague });
		assert.equal(second.status, 409);
		assert.match(second.data.error, /already has a listing subscription/);
		assert.equal((await call(DB, "POST", path, { cookie })).status, 409);
		// The customer is reused, the price was created once.
		assert.equal(stripe.callsTo("POST", "/customers").length, 1);
		assert.equal(stripe.callsTo("POST", "/prices").length, 1);

		// A comped or rejected venue has nothing to pay.
		const comped = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk", listing: "comped", name: "Comped" });
		assert.equal((await call(DB, "POST", `/api/billing/venues/${comped}/checkout`, { cookie })).status, 409);
		const rejected = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk", status: "rejected", name: "Nope" });
		assert.equal((await call(DB, "POST", `/api/billing/venues/${rejected}/checkout`, { cookie })).status, 409);
	});
});

test("checkout: Stripe failures leave no open checkout behind; an expired one is replaced", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const venueId = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk" });
		const path = `/api/billing/venues/${venueId}/checkout`;
		stripe.state.failWhen = (method, route) => route === "/checkout/sessions";
		const failed = await call(DB, "POST", path, { cookie });
		assert.equal(failed.status, 502);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM billing_checkouts").get().n, 0);
		stripe.state.failWhen = undefined;
		const first = await call(DB, "POST", path, { cookie });
		DB.sqlite.prepare("UPDATE billing_checkouts SET expires_at = ?").run(Date.now() - 1);
		const second = await call(DB, "POST", path, { cookie });
		assert.notEqual(first.data.url, second.data.url);
		assert.deepEqual(DB.sqlite.prepare("SELECT status FROM billing_checkouts ORDER BY created_at, rowid").all().map((row) => row.status), ["expired", "open"]);
	});
});

/* ----- Webhook effects on liveness ----- */

test("checkout.session.completed makes a published venue live until period end + grace; replays are skipped", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const periodEndSeconds = Math.floor(Date.now() / 1000) + 30 * 24 * 3600;
		const { venueId, session, subscription } = await subscribedVenue(DB, stripe, { completeOptions: { periodEndSeconds } });
		const row = venue(DB, venueId);
		assert.equal(row.listing_status, "active");
		assert.equal(row.listing_active_until, periodEndSeconds * 1000 + LISTING_GRACE_MS);
		assert.equal(isVenueLive(row), true);
		const stored = DB.sqlite.prepare("SELECT * FROM venue_subscriptions").get();
		assert.equal(stored.stripe_subscription_id, subscription.id);
		assert.equal(stored.venue_id, venueId);
		assert.equal(stored.status, "active");
		assert.equal(DB.sqlite.prepare("SELECT status FROM billing_checkouts").get().status, "complete");
		assert.ok(DB.sqlite.prepare(`SELECT 1 AS ok FROM venues v WHERE v.id = ? AND (v.status = 'published' AND v.listing_status = 'active' AND v.listing_active_until > ?)`).get(venueId, Date.now()));

		// The same event again: recognised, no Stripe call, no change.
		const event = stripeEvent("checkout.session.completed", session);
		assert.equal((await postWebhook(DB, event)).status, 200);
		const reads = stripe.callsTo("GET", "/subscriptions").length;
		const replay = await postWebhook(DB, event);
		assert.equal(replay.status, 200);
		assert.equal(replay.data.duplicate, true);
		assert.equal(stripe.callsTo("GET", "/subscriptions").length, reads);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_subscriptions").get().n, 1);
	});
});

test("a failed Stripe read answers 500 and isn't recorded, so Stripe's retry is processed", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const venueId = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk" });
		await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie });
		const session = [...stripe.state.sessions.values()][0];
		stripe.complete(session.id);
		const event = stripeEvent("checkout.session.completed", session);
		stripe.state.failWhen = (method, path) => path.startsWith("/subscriptions/");
		assert.equal((await postWebhook(DB, event)).status, 500);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM stripe_events").get().n, 0);
		stripe.state.failWhen = undefined;
		const retried = await postWebhook(DB, event);
		assert.equal(retried.status, 200);
		assert.equal(retried.data.duplicate, undefined);
		assert.equal(venue(DB, venueId).listing_status, "active");
	});
});

test("subscription.created before checkout.session.completed links through our checkout row, never metadata alone", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const venueId = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk" });
		await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie });
		const session = [...stripe.state.sessions.values()][0];
		const subscription = stripe.complete(session.id);
		assert.equal((await postWebhook(DB, stripeEvent("customer.subscription.created", subscription))).data.result, "synced");
		assert.equal(venue(DB, venueId).listing_status, "active");
		assert.equal((await postWebhook(DB, stripeEvent("checkout.session.completed", session))).status, 200);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_subscriptions").get().n, 1);

		// Forged: metadata names our venue and checkout, but the subscription belongs to another customer.
		const otherVenue = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk", name: "Other" });
		const checkoutId = DB.sqlite.prepare("SELECT id FROM billing_checkouts").get().id;
		const forged = stripe.foreignSubscription("cus_attacker", { venue_id: otherVenue, checkout_id: checkoutId });
		assert.equal((await postWebhook(DB, stripeEvent("customer.subscription.created", forged))).data.result, "ignored");
		// Metadata naming a venue without any checkout of ours.
		const stray = stripe.foreignSubscription("cus_stray", { venue_id: otherVenue });
		assert.equal((await postWebhook(DB, stripeEvent("customer.subscription.updated", stray))).data.result, "ignored");
		assert.equal(venue(DB, otherVenue).listing_status, "inactive");
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_subscriptions").get().n, 1);
		// A checkout.session.completed for a session we never created.
		const unknown = { id: "cs_unknown", mode: "subscription", customer: "cus_x", subscription: forged.id };
		assert.equal((await postWebhook(DB, stripeEvent("checkout.session.completed", unknown))).data.result, "ignored");
	});
});

test("subscription and invoice events: cancel at period end, payment failure, renewal, cancellation, unpaid", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const { venueId, subscription, cookie } = await subscribedVenue(DB, stripe);
		const periodEnd = subscription.current_period_end * 1000;
		const overview = async () => (await call(DB, "GET", "/api/billing", { cookie })).data.subscriptions[0];

		// Cancel at period end: live until the period end, no grace.
		subscription.cancel_at_period_end = true;
		await postWebhook(DB, stripeEvent("customer.subscription.updated", subscription));
		assert.equal(venue(DB, venueId).listing_active_until, periodEnd);
		assert.equal((await overview()).cancelAtPeriodEnd, true);
		subscription.cancel_at_period_end = false;
		await postWebhook(DB, stripeEvent("customer.subscription.updated", subscription));
		assert.equal(venue(DB, venueId).listing_active_until, periodEnd + LISTING_GRACE_MS);

		// A failed renewal: past_due keeps the listing to period end + grace.
		subscription.status = "past_due";
		await postWebhook(DB, stripeEvent("invoice.payment_failed", { id: "in_1", subscription: subscription.id }));
		assert.equal(venue(DB, venueId).listing_status, "active");
		assert.equal(venue(DB, venueId).listing_active_until, periodEnd + LISTING_GRACE_MS);
		assert.equal((await overview()).status, "past_due");

		// Paid: a new period (newer API shape: invoice.parent + period on the items).
		subscription.status = "active";
		delete subscription.current_period_end;
		const nextEnd = subscription.items.data[0].current_period_end = Math.floor(Date.now() / 1000) + 60 * 24 * 3600;
		await postWebhook(DB, stripeEvent("invoice.paid", { id: "in_2", parent: { subscription_details: { subscription: subscription.id } } }));
		assert.equal(venue(DB, venueId).listing_active_until, nextEnd * 1000 + LISTING_GRACE_MS);
		assert.equal((await overview()).currentPeriodEnd, nextEnd * 1000);

		// Unpaid with the period over: not live.
		subscription.status = "unpaid";
		subscription.items.data[0].current_period_end = Math.floor(Date.now() / 1000) - 3600;
		await postWebhook(DB, stripeEvent("customer.subscription.updated", subscription));
		assert.equal(venue(DB, venueId).listing_status, "inactive");
		assert.equal(isVenueLive(venue(DB, venueId)), false);

		// Cancelled immediately: not live; the venue can start a new listing.
		subscription.status = "canceled";
		subscription.items.data[0].current_period_end = nextEnd;
		subscription.ended_at = Math.floor(Date.now() / 1000) - 1;
		await postWebhook(DB, stripeEvent("customer.subscription.deleted", subscription));
		assert.equal(venue(DB, venueId).listing_status, "inactive");
		assert.equal(isVenueLive(venue(DB, venueId)), false);
		assert.equal(await overview(), undefined, "ended subscriptions aren't current");
		assert.equal((await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie })).status, 200);
	});
});

test("entitlement rules", () => {
	const end = Math.floor(Date.now() / 1000) + 1000;
	assert.equal(entitledUntil({ status: "trialing", current_period_end: end }), end * 1000 + LISTING_GRACE_MS);
	assert.equal(entitledUntil({ status: "active", current_period_end: end, cancel_at: end - 100 }), (end - 100) * 1000);
	assert.equal(entitledUntil({ status: "canceled", current_period_end: end }), end * 1000);
	assert.equal(entitledUntil({ status: "incomplete", current_period_end: end }), null);
	assert.equal(entitledUntil({ status: "incomplete_expired", current_period_end: end }), null);
	assert.equal(entitledUntil({ status: "paused", current_period_end: end }), null);
	assert.equal(entitledUntil({ status: "something_new", current_period_end: end }), null);
	assert.equal(entitledUntil({ status: "active" }), null);
});

test("billing never touches a comp, never publishes, and stops at an unpublished venue", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const { venueId, subscription, cookie } = await subscribedVenue(DB, stripe);
		DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(venueId);
		await postWebhook(DB, stripeEvent("customer.subscription.updated", subscription));
		assert.equal(venue(DB, venueId).listing_status, "comped");

		const pending = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk", status: "pending_review", reviewedAt: null, name: "In review" });
		assert.equal((await call(DB, "POST", `/api/billing/venues/${pending}/checkout`, { cookie })).status, 200);
		const session = [...stripe.state.sessions.values()].at(-1);
		stripe.complete(session.id);
		await postWebhook(DB, stripeEvent("checkout.session.completed", session));
		const row = venue(DB, pending);
		assert.equal(row.status, "pending_review", "paying never publishes");
		assert.equal(row.listing_status, "active");
		assert.equal(isVenueLive(row), false);
	});
});

test("the success page can link a completed checkout before the webhook arrives", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const other = await signIn(DB, "other@example.com");
		const venueId = insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk" });
		await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie });
		const session = [...stripe.state.sessions.values()][0];
		const sync = (as, sessionId = session.id) => call(DB, "POST", "/api/billing/checkouts/sync", { cookie: as, body: { sessionId } });
		assert.equal((await sync(cookie)).data.status, "open");
		stripe.complete(session.id);
		assert.equal((await sync(other)).status, 404, "only the person who started it");
		assert.equal((await sync(cookie, "nope")).status, 400);
		assert.equal((await call(DB, "POST", "/api/billing/checkouts/sync", { body: { sessionId: session.id } })).status, 401);
		assert.equal((await sync(cookie)).data.status, "complete");
		assert.equal(venue(DB, venueId).listing_status, "active");
		// The webhook afterwards changes nothing.
		await postWebhook(DB, stripeEvent("checkout.session.completed", session));
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venue_subscriptions").get().n, 1);
	});
});

/* ----- Overview, portal, admin ----- */

test("GET /api/billing and the portal: signed out 401, not configured, no customer 404", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		assert.equal((await call(DB, "GET", "/api/billing")).status, 401);
		assert.equal((await call(DB, "POST", "/api/billing/portal", { body: {} })).status, 401);
		const cookie = await signIn(DB, "owner@kingsarms.co.uk");
		const off = await call(DB, "GET", "/api/billing", { cookie, env: {} });
		assert.deepEqual(off.data, { configured: false, testMode: false, pricePencePerMonth: 1000, hasBillingAccount: false, subscriptions: [] });
		assert.equal((await call(DB, "POST", "/api/billing/portal", { cookie, body: {}, env: {} })).status, 503);
		assert.equal((await call(DB, "POST", "/api/billing/portal", { cookie, body: {} })).status, 404);
		const on = await call(DB, "GET", "/api/billing", { cookie });
		assert.equal(on.data.configured, true);
		assert.equal(on.data.testMode, true);
		assert.equal(on.headers.get("Cache-Control"), "no-store");
	});
});

test("portal opens for the payer; payers who lost management keep their subscription; admins see the payer", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const { venueId, cookie } = await subscribedVenue(DB, stripe);
		const portal = await call(DB, "POST", "/api/billing/portal", { cookie, body: { venueId } });
		assert.equal(portal.status, 200);
		assert.match(portal.data.url, /^https:\/\/billing\.stripe\.com\//);
		const [created] = stripe.callsTo("POST", "/billing_portal/sessions");
		assert.equal(created.body.return_url, `http://localhost/business/venues/${venueId}`);
		assert.equal((await call(DB, "POST", "/api/billing/portal", { cookie, body: { venueId: "x" } })).status, 400);
		assert.equal((await call(DB, "POST", "/api/billing/portal", { cookie, body: { other: 1 } })).status, 400);
		stripe.state.portalConfigured = false;
		assert.equal((await call(DB, "POST", "/api/billing/portal", { cookie, body: {} })).status, 503);

		// An admin gives the venue to someone else: the listing continues, paid by the original payer.
		const newOwner = await signIn(DB, "new@kingsarms.co.uk");
		DB.sqlite.prepare("DELETE FROM venue_managers WHERE venue_id = ?").run(venueId);
		addManager(DB, venueId, "new@kingsarms.co.uk", "owner");
		const payerView = (await call(DB, "GET", "/api/billing", { cookie })).data;
		assert.equal(payerView.hasBillingAccount, true);
		assert.equal(payerView.subscriptions[0].venueId, venueId);
		assert.equal(payerView.subscriptions[0].paidByYou, true);
		const ownerView = (await call(DB, "GET", "/api/billing", { cookie: newOwner })).data;
		assert.equal(ownerView.subscriptions[0].paidByYou, false);
		assert.equal(ownerView.hasBillingAccount, false);
		assert.equal((await call(DB, "POST", `/api/billing/venues/${venueId}/checkout`, { cookie: newOwner })).status, 409, "still one per venue");

		const admin = await signIn(DB, "admin@christmasdo.test");
		DB.sqlite.prepare("INSERT INTO user_roles (user_id, role, created_at) VALUES (?, 'site_admin', ?)").run(userId(DB, "admin@christmasdo.test"), Date.now());
		const listed = (await call(DB, "GET", "/api/admin/venues", { cookie: admin })).data.venues.find((item) => item.venue.id === venueId);
		assert.deepEqual(listed.billing, {
			status: "active", currentPeriodEnd: listed.billing.currentPeriodEnd, cancelAtPeriodEnd: false, testMode: true,
			payerEmail: "owner@kingsarms.co.uk", payerManagesVenue: false,
		});
		assert.ok(listed.billing.currentPeriodEnd > Date.now());
	});
});

/* ----- Account deletion ----- */

test("deleting an account cancels the listings it pays for; refused (503) while Stripe can't be reached", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		const { venueId, cookie, subscription } = await subscribedVenue(DB, stripe);
		const id = userId(DB, "owner@kingsarms.co.uk");

		assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie, env: {} })).status, 503, "billing not configured: can't cancel");
		stripe.state.failWhen = (method, path) => path.startsWith("/subscriptions/");
		const failed = await call(DB, "DELETE", "/api/auth/me", { cookie });
		assert.equal(failed.status, 503);
		assert.match(failed.data.error, /hasn't been deleted/);
		assert.ok(DB.sqlite.prepare("SELECT 1 AS ok FROM users WHERE id = ?").get(id), "the account is kept");
		stripe.state.failWhen = undefined;

		assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie })).status, 200);
		assert.equal(stripe.callsTo("DELETE", `/subscriptions/${subscription.id}`).length, 2, "the failed attempt, then the cancellation");
		assert.equal(stripe.state.subscriptions.get(subscription.id).status, "canceled");
		const stored = DB.sqlite.prepare("SELECT user_id, venue_id, status FROM venue_subscriptions").get();
		assert.deepEqual({ ...stored }, { user_id: null, venue_id: venueId, status: "canceled" });
		const row = venue(DB, venueId);
		assert.equal(row.status, "pending_review");
		assert.equal(row.listing_status, "inactive");
		assert.equal(isVenueLive(row), false);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM billing_customers").get().n, 0);

		// The deleted webhook arrives later: still resolved, nothing breaks.
		assert.equal((await postWebhook(DB, stripeEvent("customer.subscription.deleted", stripe.state.subscriptions.get(subscription.id)))).status, 200);
	});
});

test("account deletion: someone else's subscription continues; a checkout paid after deletion is cancelled", async () => {
	const DB = createTestD1();
	const stripe = fakeStripe();
	await stripe.run(async () => {
		// The payer lost management; the (new) owner deletes their account: the payer's listing continues.
		const { venueId, subscription } = await subscribedVenue(DB, stripe);
		const owner = await signIn(DB, "new@kingsarms.co.uk");
		DB.sqlite.prepare("DELETE FROM venue_managers WHERE venue_id = ?").run(venueId);
		addManager(DB, venueId, "new@kingsarms.co.uk", "owner");
		DB.sqlite.prepare("UPDATE venues SET listing_status = 'comped' WHERE id = ?").run(venueId);
		assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: owner })).status, 200);
		assert.equal(stripe.state.subscriptions.get(subscription.id).status, "active");
		assert.equal(venue(DB, venueId).listing_status, "active", "the comp is dropped, the paid listing remains");

		// A user deletes their account while a checkout is open; Stripe expires it. If it completed anyway,
		// the subscription is cancelled as soon as we hear of it.
		const leaver = await signIn(DB, "leaver@example.com");
		const created = insertVenue(DB, { ownerEmail: "leaver@example.com", status: "pending_review", reviewedAt: null, createdBy: userId(DB, "leaver@example.com"), name: "Pop-up" });
		await call(DB, "POST", `/api/billing/venues/${created}/checkout`, { cookie: leaver });
		const session = [...stripe.state.sessions.values()].at(-1);
		const paid = stripe.complete(session.id); // paid just before the expiry call
		assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie: leaver })).status, 200);
		assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM venues WHERE id = ?").get(created).n, 0, "unreviewed venue deleted with the account");
		const late = await postWebhook(DB, stripeEvent("checkout.session.completed", session));
		assert.equal(late.data.result, "cancelled");
		assert.equal(stripe.state.subscriptions.get(paid.id).status, "canceled");
	});
});

test("account deletion without any billing still works when billing isn't configured", async () => {
	const DB = createTestD1();
	const cookie = await signIn(DB, "owner@kingsarms.co.uk");
	insertVenue(DB, { ownerEmail: "owner@kingsarms.co.uk" });
	assert.equal((await call(DB, "DELETE", "/api/auth/me", { cookie, env: {} })).status, 200);
});
