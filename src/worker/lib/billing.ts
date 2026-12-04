/**
 * Venue listing billing: £10 per venue per month (LISTING_PRICE_PENCE_PER_MONTH), one Stripe
 * subscription per venue, paid by the account that starts it (migrations/0017_venue_billing.sql).
 *
 * Billing ONLY writes venues.listing_status / venues.listing_active_until (recomputed from
 * venue_subscriptions.entitled_until by {@link recomputeListingStatement}) and its own tables. Whether a
 * profile is public stays decided by lib/venues.ts liveVenueSql()/isVenueLive(); publishing stays with
 * admin review.
 *
 * Trust: webhooks are signature-checked (lib/stripe.ts), and every subscription is mapped to a venue
 * through OUR billing_checkouts row (created before redirecting to Stripe) — Stripe metadata is only a
 * pointer to that row, accepted when the Stripe customer matches the one we stored. State is always
 * re-read from the Stripe API (GET /subscriptions/:id), so out-of-order or replayed events converge.
 */
import type { Context } from "hono";
import { publicOrigin } from "../../shared/origin.ts";
import {
	ENDED_SUBSCRIPTION_STATUSES, SUBSCRIPTION_STATUSES, type AdminVenueBillingDto, type BillingOverviewDto, type SubscriptionStatus,
} from "../../shared/venue-billing.ts";
import { LISTING_PRICE_PENCE_PER_MONTH } from "../../shared/venue-profile.ts";
import type { AppEnv } from "../types.ts";
import type { SessionUser } from "./auth.ts";
import { apiError, requireDb } from "./http.ts";
import { stripeConfig, StripeError, stripeRequest, type StripeConfig } from "./stripe.ts";
import { isValidUuid } from "./validation.ts";
import { ACCOUNT_DELETION_VENUES_SQL, type VenueRow } from "./venues.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A renewing listing stays live this long past the period end while Stripe collects the payment. */
export const LISTING_GRACE_MS = 3 * DAY_MS;
/** Stripe's minimum Checkout Session lifetime is 30 minutes. */
export const CHECKOUT_LIFETIME_MS = 31 * 60 * 1000;
/** Processed webhook event ids are kept this long (Stripe retries for up to 3 days). */
export const STRIPE_EVENT_RETENTION_MS = 30 * DAY_MS;
/**
 * The Stripe Price is found (or created on first use) by this lookup key, so no dashboard setup is
 * needed. The amount is part of the key: changing LISTING_PRICE_PENCE_PER_MONTH creates a new Price for
 * new subscriptions; existing subscriptions keep theirs until moved in the Stripe dashboard.
 */
export const LISTING_PRICE_LOOKUP_KEY = `venue_listing_monthly_gbp_${LISTING_PRICE_PENCE_PER_MONTH}`;
export const LISTING_PRODUCT_NAME = "Christmas Do venue listing";

const ENDED_SQL = `(${ENDED_SUBSCRIPTION_STATUSES.map((status) => `'${status}'`).join(", ")})`;

export const BILLING_NOT_CONFIGURED = "Billing isn't set up yet. Online payment for listings is coming soon.";

/** The Stripe configuration, or 503 "Billing isn't set up yet". */
export function requireStripe(c: Context<AppEnv>): StripeConfig {
	const config = stripeConfig(c.env);
	if (!config) throw apiError(503, BILLING_NOT_CONFIGURED);
	return config;
}

/** A friendly error for a failed Stripe call (details are logged without secrets or personal data). */
function stripeFailure(error: unknown, action: string) {
	if (error instanceof StripeError) {
		console.error(`billing: ${action} failed`, error.status, error.type ?? "", error.code ?? "");
		return apiError(502, "We couldn't reach our payment provider. Please try again in a minute.");
	}
	return error;
}

/* ----- Stripe objects (only the fields we read) ----- */

type Expandable = string | { id: string } | null | undefined;

export interface StripeSubscription {
	id: string;
	customer: Expandable;
	status: string;
	/** API versions before 2025-03-31 ("basil"). */
	current_period_end?: number | null;
	/** Basil and later: the period lives on each item. */
	items?: { data?: { current_period_end?: number | null }[] };
	cancel_at_period_end?: boolean;
	cancel_at?: number | null;
	ended_at?: number | null;
	metadata?: Record<string, string>;
}

interface StripeCheckoutSession {
	id: string;
	mode?: string;
	status?: string;
	customer?: Expandable;
	subscription?: Expandable;
	url?: string | null;
}

interface StripeInvoice {
	subscription?: Expandable;
	parent?: { subscription_details?: { subscription?: Expandable } | null } | null;
}

export interface StripeEvent {
	id: string;
	type: string;
	livemode?: boolean;
	data: { object: Record<string, unknown> };
}

function idOf(value: Expandable): string | undefined {
	if (typeof value === "string") return value;
	if (value && typeof value === "object" && typeof value.id === "string") return value.id;
	return undefined;
}

function normaliseStatus(status: string): SubscriptionStatus {
	return (SUBSCRIPTION_STATUSES as readonly string[]).includes(status) ? status as SubscriptionStatus : "incomplete";
}

/** End of the current period in ms (top level before API 2025-03-31, per item since). */
export function periodEndMs(subscription: StripeSubscription): number | null {
	if (typeof subscription.current_period_end === "number") return subscription.current_period_end * 1000;
	const ends = (subscription.items?.data ?? []).map((item) => item.current_period_end).filter((end): end is number => typeof end === "number");
	return ends.length ? Math.max(...ends) * 1000 : null;
}

/**
 * What a subscription pays for, in ms (null: nothing):
 * - active / trialing / past_due: to the period end, plus {@link LISTING_GRACE_MS} while it renews
 *   (no grace once it is set to cancel — it simply ends at the period end);
 * - canceled: until it ended (the period end for a cancel-at-period-end, now for an immediate cancel);
 * - unpaid: to the period end (Stripe gave up collecting);
 * - incomplete / incomplete_expired / paused: nothing.
 */
export function entitledUntil(subscription: StripeSubscription): number | null {
	const status = normaliseStatus(subscription.status);
	const periodEnd = periodEndMs(subscription);
	if (periodEnd === null) return null;
	const cancelling = subscription.cancel_at_period_end === true || typeof subscription.cancel_at === "number";
	switch (status) {
		case "active":
		case "trialing":
		case "past_due": {
			if (!cancelling) return periodEnd + LISTING_GRACE_MS;
			const cancelAt = typeof subscription.cancel_at === "number" ? subscription.cancel_at * 1000 : periodEnd;
			return Math.min(cancelAt, periodEnd);
		}
		case "canceled":
			return typeof subscription.ended_at === "number" ? Math.min(subscription.ended_at * 1000, periodEnd) : periodEnd;
		case "unpaid":
			return periodEnd;
		default:
			return null;
	}
}

/* ----- Venue listing (the only writes billing makes to venues) ----- */

/**
 * Recomputes the venue's listing from its subscriptions: listing_active_until = the latest entitlement;
 * listing_status 'active' while that is in the future, else 'inactive'. A comped listing stays comped
 * (un-comping falls back to listing_active_until, routes/admin.ts).
 */
export function recomputeListingStatement(db: D1Database, venueId: string, now = Date.now()): D1PreparedStatement {
	return db.prepare(`
		UPDATE venues SET
			listing_active_until = (SELECT MAX(entitled_until) FROM venue_subscriptions WHERE venue_id = ?),
			listing_status = CASE WHEN listing_status = 'comped' THEN 'comped'
				WHEN COALESCE((SELECT MAX(entitled_until) FROM venue_subscriptions WHERE venue_id = ?), 0) > ? THEN 'active'
				ELSE 'inactive' END
		WHERE id = ?
	`).bind(venueId, venueId, now, venueId);
}

function subscriptionValues(subscription: StripeSubscription) {
	const status = normaliseStatus(subscription.status);
	return {
		status,
		currentPeriodEnd: periodEndMs(subscription),
		cancelAtPeriodEnd: !ENDED_SUBSCRIPTION_STATUSES.includes(status) &&
			(subscription.cancel_at_period_end === true || typeof subscription.cancel_at === "number") ? 1 : 0,
		entitledUntil: entitledUntil(subscription),
	};
}

/* ----- Price and customer ----- */

const priceCache = new Map<string, string>();

/** Forgets the cached Price id (tests; a new isolate starts empty anyway). */
export function clearListingPriceCache(): void {
	priceCache.clear();
}

interface StripePrice {
	id: string;
	unit_amount?: number | null;
	currency?: string;
	recurring?: { interval?: string; interval_count?: number } | null;
	active?: boolean;
}

/** The listing Price id: found by lookup key, or created (with its Product) the first time. */
export async function listingPriceId(config: StripeConfig): Promise<string> {
	const cacheKey = `${config.secretKey}\n${LISTING_PRICE_LOOKUP_KEY}`;
	const cached = priceCache.get(cacheKey);
	if (cached) return cached;
	const found = await stripeRequest<{ data: StripePrice[] }>(config, "GET", "/prices", {
		lookup_keys: [LISTING_PRICE_LOOKUP_KEY], active: true, limit: 1,
	});
	let price = found.data[0];
	if (price) {
		if (price.unit_amount !== LISTING_PRICE_PENCE_PER_MONTH || price.currency !== "gbp" || price.recurring?.interval !== "month" ||
			(price.recurring.interval_count ?? 1) !== 1) {
			console.error("billing: the Stripe price with our lookup key doesn't match LISTING_PRICE_PENCE_PER_MONTH");
			throw apiError(503, "Billing isn't set up correctly yet. Please try again later.");
		}
	} else {
		price = await stripeRequest<StripePrice>(config, "POST", "/prices", {
			currency: "gbp",
			unit_amount: LISTING_PRICE_PENCE_PER_MONTH,
			recurring: { interval: "month" },
			lookup_key: LISTING_PRICE_LOOKUP_KEY,
			product_data: { name: LISTING_PRODUCT_NAME },
			metadata: { app: "christmasdo" },
		}, { idempotencyKey: `price-${LISTING_PRICE_LOOKUP_KEY}` });
	}
	priceCache.set(cacheKey, price.id);
	return price.id;
}

async function findCustomerId(db: D1Database, userId: string, config: StripeConfig): Promise<string | null> {
	return db.prepare("SELECT stripe_customer_id FROM billing_customers WHERE user_id = ? AND livemode = ?")
		.bind(userId, config.livemode ? 1 : 0).first<string>("stripe_customer_id");
}

/** The account's Stripe customer in this mode, created on first checkout (one per account per mode). */
async function ensureCustomer(db: D1Database, config: StripeConfig, user: SessionUser): Promise<string> {
	const existing = await findCustomerId(db, user.id, config);
	if (existing) return existing;
	const customer = await stripeRequest<{ id: string }>(config, "POST", "/customers", {
		email: user.email,
		metadata: { user_id: user.id, app: "christmasdo" },
	}, { idempotencyKey: `customer-${crypto.randomUUID()}` });
	// A concurrent first checkout may have stored one already: keep that one.
	await db.prepare(`INSERT INTO billing_customers (user_id, livemode, stripe_customer_id, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, livemode) DO NOTHING`).bind(user.id, config.livemode ? 1 : 0, customer.id, Date.now()).run();
	return (await findCustomerId(db, user.id, config)) ?? customer.id;
}

/* ----- Checkout and portal ----- */

interface CheckoutRow {
	id: string;
	venue_id: string | null;
	user_id: string | null;
	livemode: number;
	stripe_customer_id: string;
	stripe_session_id: string | null;
	url: string | null;
	status: "open" | "complete" | "expired";
	stripe_subscription_id: string | null;
	expires_at: number;
}

const CHECKOUT_COLUMNS = "id, venue_id, user_id, livemode, stripe_customer_id, stripe_session_id, url, status, stripe_subscription_id, expires_at";
const checkoutBusy = "Someone is already setting up payment for this venue. Please try again in half an hour.";

/** True when the venue has a subscription that hasn't ended (in this mode): one per venue. */
async function hasCurrentSubscription(db: D1Database, venueId: string, livemode: number): Promise<boolean> {
	return !!(await db.prepare(`SELECT 1 AS ok FROM venue_subscriptions WHERE venue_id = ? AND livemode = ? AND status NOT IN ${ENDED_SQL} LIMIT 1`)
		.bind(venueId, livemode).first());
}

/**
 * Starts a listing: a Stripe Checkout Session (subscription, one line item) for the venue, returning
 * its URL. Refused (409) while the venue has a current subscription or is comped. Two clicks share one
 * session (one open checkout per venue, race-safe by a unique index).
 */
export async function startCheckout(c: Context<AppEnv>, venue: VenueRow, user: SessionUser): Promise<string> {
	const config = requireStripe(c);
	const db = requireDb(c);
	const livemode = config.livemode ? 1 : 0;
	const now = Date.now();
	if (venue.listing_status === "comped") throw apiError(409, "This venue is listed free of charge, so there's nothing to pay.");
	if (venue.status === "rejected") throw apiError(409, "This venue wasn't approved, so it can't be listed. Send it for review again first.");
	if (await hasCurrentSubscription(db, venue.id, livemode)) {
		throw apiError(409, "This venue already has a listing subscription. Use “Manage billing” to change or cancel it.");
	}
	await db.prepare("UPDATE billing_checkouts SET status = 'expired' WHERE venue_id = ? AND status = 'open' AND (expires_at <= ? OR livemode <> ?)")
		.bind(venue.id, now, livemode).run();
	const open = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE venue_id = ? AND status = 'open'`).bind(venue.id).first<CheckoutRow>();
	if (open) {
		if (open.user_id === user.id && open.url) return open.url;
		throw apiError(409, checkoutBusy);
	}

	let priceId: string;
	let customerId: string;
	try {
		priceId = await listingPriceId(config);
		customerId = await ensureCustomer(db, config, user);
	} catch (error) {
		throw stripeFailure(error, "checkout setup");
	}
	const id = crypto.randomUUID();
	const expiresAt = now + CHECKOUT_LIFETIME_MS;
	try {
		await db.prepare(`INSERT INTO billing_checkouts (id, venue_id, user_id, livemode, stripe_customer_id, status, expires_at, created_at)
			VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`).bind(id, venue.id, user.id, livemode, customerId, expiresAt, now).run();
	} catch {
		throw apiError(409, checkoutBusy); // another click got there first (billing_checkouts_one_open)
	}
	const origin = publicOrigin(c.req.url);
	const editor = `${origin}/business/venues/${venue.id}`;
	const metadata = { venue_id: venue.id, user_id: user.id, checkout_id: id };
	let session: StripeCheckoutSession;
	try {
		session = await stripeRequest<StripeCheckoutSession>(config, "POST", "/checkout/sessions", {
			mode: "subscription",
			customer: customerId,
			line_items: [{ price: priceId, quantity: 1 }],
			client_reference_id: id,
			success_url: `${editor}?billing=success&session_id={CHECKOUT_SESSION_ID}`,
			cancel_url: `${editor}?billing=cancelled`,
			expires_at: Math.floor(expiresAt / 1000),
			metadata,
			subscription_data: { metadata, description: `Listing: ${venue.name}`.slice(0, 500) },
		}, { idempotencyKey: `checkout-${id}` });
	} catch (error) {
		await db.prepare("DELETE FROM billing_checkouts WHERE id = ?").bind(id).run();
		throw stripeFailure(error, "checkout");
	}
	if (!session.url) {
		await db.prepare("DELETE FROM billing_checkouts WHERE id = ?").bind(id).run();
		throw apiError(502, "We couldn't reach our payment provider. Please try again in a minute.");
	}
	await db.prepare("UPDATE billing_checkouts SET stripe_session_id = ?, url = ? WHERE id = ?").bind(session.id, session.url, id).run();
	return session.url;
}

/** A Stripe Billing Portal session for the account's customer (cards, cancellation, invoices). */
export async function startPortal(c: Context<AppEnv>, user: SessionUser, returnPath: string): Promise<string> {
	const config = requireStripe(c);
	const customerId = await findCustomerId(requireDb(c), user.id, config);
	if (!customerId) throw apiError(404, "You haven't paid for a listing yet, so there's no billing to manage.");
	try {
		const session = await stripeRequest<{ url: string }>(config, "POST", "/billing_portal/sessions", {
			customer: customerId,
			return_url: `${publicOrigin(c.req.url)}${returnPath}`,
		});
		return session.url;
	} catch (error) {
		if (error instanceof StripeError && error.status === 400 && /configuration/i.test(error.message)) {
			console.error("billing: the Stripe customer portal hasn't been configured (README → Billing)");
			throw apiError(503, "Billing management isn't set up yet. Please try again later.");
		}
		throw stripeFailure(error, "portal");
	}
}

/* ----- Applying Stripe state ----- */

type SyncResult = "synced" | "ignored" | "cancelled";

/** Cancels a subscription now (no proration); an already-ended one is returned as it is. */
async function cancelNow(config: StripeConfig, subscriptionId: string): Promise<StripeSubscription> {
	try {
		return await stripeRequest<StripeSubscription>(config, "DELETE", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
	} catch (error) {
		const current = await stripeRequest<StripeSubscription>(config, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
		if (ENDED_SUBSCRIPTION_STATUSES.includes(normaliseStatus(current.status))) return current;
		throw error;
	}
}

/**
 * Re-reads the subscription from Stripe and stores it. A subscription we don't know yet is linked to
 * its venue only through our checkout row (`checkout`, or the one `metadata.checkout_id` names) and
 * only when its customer is the one that checkout was created for. If the payer's account or the venue
 * has gone meanwhile, the subscription is cancelled at once. Throws on Stripe failures (the webhook
 * answers 500 so Stripe retries).
 */
export async function syncSubscription(db: D1Database, config: StripeConfig, subscriptionId: string, checkout?: CheckoutRow): Promise<SyncResult> {
	if (!/^sub_\w{1,250}$/.test(subscriptionId)) return "ignored";
	let subscription = await stripeRequest<StripeSubscription>(config, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
	const customerId = idOf(subscription.customer);
	const now = Date.now();
	const existing = await db.prepare("SELECT id, venue_id, stripe_customer_id FROM venue_subscriptions WHERE stripe_subscription_id = ?")
		.bind(subscription.id).first<{ id: string; venue_id: string | null; stripe_customer_id: string }>();

	if (existing) {
		if (existing.stripe_customer_id !== customerId) {
			console.warn("billing: subscription customer changed; ignored");
			return "ignored";
		}
		const values = subscriptionValues(subscription);
		await db.batch([
			db.prepare(`UPDATE venue_subscriptions SET status = ?, current_period_end = ?, cancel_at_period_end = ?, entitled_until = ?, updated_at = ?
				WHERE id = ?`).bind(values.status, values.currentPeriodEnd, values.cancelAtPeriodEnd, values.entitledUntil, now, existing.id),
			...(existing.venue_id ? [recomputeListingStatement(db, existing.venue_id, now)] : []),
		]);
		return "synced";
	}

	let link = checkout;
	const pointer = subscription.metadata?.checkout_id;
	if (!link && isValidUuid(pointer)) {
		link = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE id = ?`).bind(pointer.toLowerCase()).first<CheckoutRow>() ?? undefined;
	}
	if (!link || link.stripe_customer_id !== customerId || link.livemode !== (config.livemode ? 1 : 0) ||
		(link.stripe_subscription_id !== null && link.stripe_subscription_id !== subscription.id)) {
		console.warn("billing: subscription not started through our checkout; ignored");
		return "ignored";
	}
	let result: SyncResult = "synced";
	if ((!link.user_id || !link.venue_id) && !ENDED_SUBSCRIPTION_STATUSES.includes(normaliseStatus(subscription.status))) {
		// Paid after the account or the venue was deleted: nobody can use or manage it.
		subscription = await cancelNow(config, subscription.id);
		result = "cancelled";
	}
	const values = subscriptionValues(subscription);
	await db.batch([
		db.prepare(`INSERT INTO venue_subscriptions (id, venue_id, user_id, livemode, stripe_customer_id, stripe_subscription_id, status,
				current_period_end, cancel_at_period_end, entitled_until, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = excluded.status, current_period_end = excluded.current_period_end,
				cancel_at_period_end = excluded.cancel_at_period_end, entitled_until = excluded.entitled_until, updated_at = excluded.updated_at`)
			.bind(crypto.randomUUID(), link.venue_id, link.user_id, link.livemode, link.stripe_customer_id, subscription.id, values.status,
				values.currentPeriodEnd, values.cancelAtPeriodEnd, values.entitledUntil, now, now),
		db.prepare("UPDATE billing_checkouts SET status = 'complete', stripe_subscription_id = ? WHERE id = ?").bind(subscription.id, link.id),
		...(link.venue_id ? [recomputeListingStatement(db, link.venue_id, now)] : []),
	]);
	return result;
}

/** A completed Checkout Session: links its subscription to the venue of OUR checkout row. */
async function completeCheckout(db: D1Database, config: StripeConfig, session: StripeCheckoutSession): Promise<SyncResult> {
	if (typeof session.id !== "string") return "ignored";
	const row = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE stripe_session_id = ?`).bind(session.id).first<CheckoutRow>();
	const subscriptionId = idOf(session.subscription);
	if (!row || session.mode !== "subscription" || !subscriptionId) return "ignored";
	if (idOf(session.customer) !== row.stripe_customer_id) {
		console.warn("billing: checkout customer mismatch; ignored");
		return "ignored";
	}
	return syncSubscription(db, config, subscriptionId, row);
}

const SUBSCRIPTION_EVENTS = new Set([
	"customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
	"customer.subscription.paused", "customer.subscription.resumed",
]);
const INVOICE_EVENTS = new Set(["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed"]);

/** Applies one verified webhook event. Unknown event types are ignored. */
export async function handleStripeEvent(db: D1Database, config: StripeConfig, event: StripeEvent): Promise<SyncResult> {
	const object = event.data.object;
	if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
		return completeCheckout(db, config, object as unknown as StripeCheckoutSession);
	}
	if (event.type === "checkout.session.expired") {
		if (typeof object.id !== "string") return "ignored";
		await db.prepare("UPDATE billing_checkouts SET status = 'expired' WHERE stripe_session_id = ? AND status = 'open'").bind(object.id).run();
		return "synced";
	}
	if (SUBSCRIPTION_EVENTS.has(event.type)) {
		return typeof object.id === "string" ? syncSubscription(db, config, object.id) : "ignored";
	}
	if (INVOICE_EVENTS.has(event.type)) {
		const invoice = object as StripeInvoice;
		const subscriptionId = idOf(invoice.subscription) ?? idOf(invoice.parent?.subscription_details?.subscription);
		return subscriptionId ? syncSubscription(db, config, subscriptionId) : "ignored";
	}
	return "ignored";
}

/**
 * The success page's "check now": if our checkout (the caller's) has completed at Stripe, link it
 * without waiting for the webhook. Same code path as the webhook.
 */
export async function syncCheckoutSession(c: Context<AppEnv>, user: SessionUser, sessionId: string): Promise<CheckoutRow["status"]> {
	const config = requireStripe(c);
	const db = requireDb(c);
	const row = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE stripe_session_id = ? AND user_id = ?`)
		.bind(sessionId, user.id).first<CheckoutRow>();
	if (!row) throw apiError(404, "We couldn't find that payment.");
	if (row.status !== "open") return row.status;
	try {
		const session = await stripeRequest<StripeCheckoutSession>(config, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
		if (session.status === "complete") {
			await completeCheckout(db, config, session);
			return "complete";
		}
		if (session.status === "expired") {
			await db.prepare("UPDATE billing_checkouts SET status = 'expired' WHERE id = ? AND status = 'open'").bind(row.id).run();
			return "expired";
		}
		return "open";
	} catch (error) {
		throw stripeFailure(error, "checkout sync");
	}
}

/** Records a processed event and prunes old ones. */
export function recordEventStatements(db: D1Database, event: StripeEvent, now = Date.now()): D1PreparedStatement[] {
	return [
		db.prepare("INSERT INTO stripe_events (id, type, received_at) VALUES (?, ?, ?) ON CONFLICT (id) DO NOTHING")
			.bind(event.id, event.type.slice(0, 100), now),
		db.prepare("DELETE FROM stripe_events WHERE received_at < ?").bind(now - STRIPE_EVENT_RETENTION_MS),
		db.prepare("DELETE FROM billing_checkouts WHERE status <> 'open' AND stripe_subscription_id IS NULL AND created_at < ?")
			.bind(now - STRIPE_EVENT_RETENTION_MS),
	];
}

/* ----- Account deletion ----- */

/**
 * Deleting an account stops everything it pays for: open checkouts are expired and every current
 * subscription the account pays for — or of a venue deleted with the account — is cancelled at once
 * (no proration). Venues it no longer pays for are unaffected (another payer's listing continues).
 * Runs BEFORE the deletion batch; throws 503 when Stripe isn't configured or can't be reached, so an
 * account is never deleted while it is still being charged.
 */
export async function cancelBillingForAccountDeletion(c: Context<AppEnv>, userId: string): Promise<void> {
	const db = requireDb(c);
	const [checkouts, subscriptions] = await Promise.all([
		db.prepare("SELECT id, stripe_session_id, livemode FROM billing_checkouts WHERE user_id = ? AND status = 'open'").bind(userId)
			.all<{ id: string; stripe_session_id: string | null; livemode: number }>(),
		db.prepare(`SELECT id, venue_id, stripe_subscription_id, livemode FROM venue_subscriptions WHERE status NOT IN ${ENDED_SQL}
			AND (user_id = ? OR venue_id IN (SELECT id FROM venues WHERE ${ACCOUNT_DELETION_VENUES_SQL}))`).bind(userId, userId, userId)
			.all<{ id: string; venue_id: string | null; stripe_subscription_id: string; livemode: number }>(),
	]);
	if (checkouts.results.length === 0 && subscriptions.results.length === 0) return;
	const config = stripeConfig(c.env);
	const unavailable = "We couldn't cancel your venue listing payments just now, so your account hasn't been deleted. Please try again later.";
	if (!config) throw apiError(503, unavailable);
	const livemode = config.livemode ? 1 : 0;
	const now = Date.now();
	for (const checkout of checkouts.results) {
		// Best effort: a session that completes anyway is cancelled by syncSubscription (payer gone).
		if (checkout.stripe_session_id && checkout.livemode === livemode) {
			await stripeRequest(config, "POST", `/checkout/sessions/${encodeURIComponent(checkout.stripe_session_id)}/expire`).catch(() => undefined);
		}
	}
	const statements: D1PreparedStatement[] = [
		db.prepare("UPDATE billing_checkouts SET status = 'expired' WHERE user_id = ? AND status = 'open'").bind(userId),
	];
	const venues = new Set<string>();
	for (const row of subscriptions.results) {
		let values: ReturnType<typeof subscriptionValues>;
		if (row.livemode === livemode) {
			try {
				values = subscriptionValues(await cancelNow(config, row.stripe_subscription_id));
			} catch (error) {
				if (error instanceof StripeError) {
					console.error("billing: cancel on account deletion failed", error.status, error.code ?? "");
					throw apiError(503, unavailable);
				}
				throw error;
			}
		} else {
			// The other mode's key isn't configured (e.g. a leftover test subscription after going live).
			values = { status: "canceled", currentPeriodEnd: null, cancelAtPeriodEnd: 0, entitledUntil: now };
		}
		statements.push(db.prepare(`UPDATE venue_subscriptions SET status = ?, cancel_at_period_end = ?, entitled_until = ?, updated_at = ? WHERE id = ?`)
			.bind(values.status, values.cancelAtPeriodEnd, values.entitledUntil, now, row.id));
		if (row.venue_id) venues.add(row.venue_id);
	}
	for (const venueId of venues) statements.push(recomputeListingStatement(db, venueId, now));
	await db.batch(statements);
}

/* ----- Reads ----- */

/** GET /api/billing for the signed-in account. */
export async function billingOverview(c: Context<AppEnv>, user: SessionUser): Promise<BillingOverviewDto> {
	const config = stripeConfig(c.env);
	const base = { configured: !!config, testMode: !!config && !config.livemode, pricePencePerMonth: LISTING_PRICE_PENCE_PER_MONTH };
	if (!config) return { ...base, hasBillingAccount: false, subscriptions: [] };
	const db = requireDb(c);
	const livemode = config.livemode ? 1 : 0;
	const [customer, rows] = await Promise.all([
		findCustomerId(db, user.id, config),
		db.prepare(`
			SELECT s.venue_id, v.name AS venue_name, s.status, s.current_period_end, s.cancel_at_period_end, s.user_id
			FROM venue_subscriptions s LEFT JOIN venues v ON v.id = s.venue_id
			WHERE s.livemode = ? AND s.status NOT IN ${ENDED_SQL} AND s.venue_id IS NOT NULL
				AND (s.user_id = ? OR s.venue_id IN (SELECT venue_id FROM venue_managers WHERE user_id = ?))
			ORDER BY s.created_at DESC LIMIT 100
		`).bind(livemode, user.id, user.id).all<{
			venue_id: string; venue_name: string | null; status: SubscriptionStatus; current_period_end: number | null;
			cancel_at_period_end: number; user_id: string | null;
		}>(),
	]);
	return {
		...base,
		hasBillingAccount: !!customer,
		subscriptions: rows.results.map((row) => ({
			venueId: row.venue_id,
			venueName: row.venue_name,
			status: row.status,
			currentPeriodEnd: row.current_period_end,
			cancelAtPeriodEnd: row.cancel_at_period_end === 1,
			paidByYou: row.user_id === user.id,
		})),
	};
}

/** SQL expression (JSON or NULL): the venue's latest subscription, for site admins. */
export function adminBillingSql(alias = "v"): string {
	return `(SELECT json_object('status', s.status, 'currentPeriodEnd', s.current_period_end, 'cancelAtPeriodEnd', s.cancel_at_period_end,
		'livemode', s.livemode, 'payerEmail', pu.email,
		'payerManagesVenue', EXISTS (SELECT 1 FROM venue_managers pm WHERE pm.venue_id = s.venue_id AND pm.user_id = s.user_id))
		FROM venue_subscriptions s LEFT JOIN users pu ON pu.id = s.user_id
		WHERE s.venue_id = ${alias}.id ORDER BY s.created_at DESC LIMIT 1)`;
}

export function adminBillingDto(json: string | null): AdminVenueBillingDto | null {
	if (!json) return null;
	const row = JSON.parse(json) as { status: SubscriptionStatus; currentPeriodEnd: number | null; cancelAtPeriodEnd: number; livemode: number; payerEmail: string | null; payerManagesVenue: number };
	return {
		status: row.status,
		currentPeriodEnd: row.currentPeriodEnd,
		cancelAtPeriodEnd: row.cancelAtPeriodEnd === 1,
		testMode: row.livemode === 0,
		payerEmail: row.payerEmail,
		payerManagesVenue: row.payerManagesVenue === 1,
	};
}
