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
 * re-read from the Stripe API (GET /subscriptions/:id), so out-of-order or replayed events converge;
 * canceled / incomplete_expired are terminal and never overwritten.
 *
 * Mode: only subscriptions in the configured mode count towards a listing — live rows with live keys;
 * with test keys, none unless BILLING_TEST_LISTINGS_LIVE="true" ({@link listingMode}).
 */
import type { Context } from "hono";
import { publicOrigin } from "../../shared/origin.ts";
import {
	ENDED_SUBSCRIPTION_STATUSES, SUBSCRIPTION_STATUSES, type AdminVenueBillingDto, type BillingOverviewDto, type CheckoutSyncStatus,
	type RefundStatus, type SubscriptionEndedReason, type SubscriptionStatus,
} from "../../shared/venue-billing.ts";
import { LISTING_PRICE_PENCE_PER_MONTH } from "../../shared/venue-profile.ts";
import type { AppEnv } from "../types.ts";
import type { SessionUser } from "./auth.ts";
import { apiError, requireDb } from "./http.ts";
import { stripeConfig, StripeError, stripeRequest, type StripeConfig } from "./stripe.ts";
import { isValidUuid } from "./validation.ts";
import { ACCOUNT_DELETION_VENUES_SQL, type VenueRow } from "./venues.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A renewing listing stays live this long past the paid period while Stripe collects the payment. */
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
const PROVIDER_DOWN = "We couldn't reach our payment provider. Please try again in a minute.";

/** The Stripe configuration, or 503 "Billing isn't set up yet". */
export function requireStripe(c: Context<AppEnv>): StripeConfig {
	const config = stripeConfig(c.env);
	if (!config) throw apiError(503, BILLING_NOT_CONFIGURED);
	return config;
}

/** 1 / 0 for the mode whose subscriptions make listings live, or -1 when none do (test keys by default). */
export function listingMode(config: StripeConfig | null): number {
	if (!config) return -1;
	if (config.livemode) return 1;
	return config.testListingsLive ? 0 : -1;
}

const modeOf = (config: StripeConfig) => (config.livemode ? 1 : 0);

/** A friendly error for a failed Stripe call (details are logged without secrets or personal data). */
function stripeFailure(error: unknown, action: string) {
	if (error instanceof StripeError) {
		console.error(`billing: ${action} failed`, error.status, error.type ?? "", error.code ?? "");
		return apiError(502, PROVIDER_DOWN);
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
	current_period_start?: number | null;
	current_period_end?: number | null;
	/** Basil and later: the period lives on each item. */
	items?: { data?: { current_period_start?: number | null; current_period_end?: number | null }[] };
	cancel_at_period_end?: boolean;
	cancel_at?: number | null;
	ended_at?: number | null;
	latest_invoice?: Expandable;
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
	id?: string;
	subscription?: Expandable;
	parent?: { subscription_details?: { subscription?: Expandable } | null } | null;
	amount_paid?: number;
	/** Before 2025-03-31. */
	payment_intent?: Expandable;
	charge?: Expandable;
	/** 2025-03-31 and later (expand[]=payments). */
	payments?: { data?: { payment?: { payment_intent?: Expandable; charge?: Expandable } }[] };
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

const isEnded = (status: string) => ENDED_SUBSCRIPTION_STATUSES.includes(normaliseStatus(status));

function periodBoundaryMs(subscription: StripeSubscription, key: "current_period_start" | "current_period_end"): number | null {
	const top = subscription[key];
	if (typeof top === "number") return top * 1000;
	const values = (subscription.items?.data ?? []).map((item) => item[key]).filter((value): value is number => typeof value === "number");
	return values.length ? Math.max(...values) * 1000 : null;
}

/** End of the current period in ms (top level before API 2025-03-31, per item since). */
export const periodEndMs = (subscription: StripeSubscription) => periodBoundaryMs(subscription, "current_period_end");
/** Start of the current period in ms. */
export const periodStartMs = (subscription: StripeSubscription) => periodBoundaryMs(subscription, "current_period_start");

/**
 * What a subscription pays for, in ms (null: nothing). Stripe moves the period forward when it bills the
 * renewal, so for an unpaid renewal the CURRENT period is the unpaid one and its start is where payment
 * stopped:
 * - active / trialing: to the period end, plus {@link LISTING_GRACE_MS} while it renews (no grace once
 *   it is set to cancel — it simply ends then);
 * - past_due: to the period START plus grace (Stripe is still retrying the renewal);
 * - unpaid: to the period start (Stripe gave up);
 * - canceled: until it ended (no later than the period end);
 * - incomplete / incomplete_expired / paused: nothing.
 */
export function entitledUntil(subscription: StripeSubscription): number | null {
	const status = normaliseStatus(subscription.status);
	const periodEnd = periodEndMs(subscription);
	const periodStart = periodStartMs(subscription);
	const cancelling = subscription.cancel_at_period_end === true || typeof subscription.cancel_at === "number";
	switch (status) {
		case "active":
		case "trialing": {
			if (periodEnd === null) return null;
			if (!cancelling) return periodEnd + LISTING_GRACE_MS;
			const cancelAt = typeof subscription.cancel_at === "number" ? subscription.cancel_at * 1000 : periodEnd;
			return Math.min(cancelAt, periodEnd);
		}
		case "past_due":
			return periodStart === null ? null : periodStart + LISTING_GRACE_MS;
		case "unpaid":
			return periodStart;
		case "canceled":
			if (periodEnd === null) return typeof subscription.ended_at === "number" ? subscription.ended_at * 1000 : null;
			return typeof subscription.ended_at === "number" ? Math.min(subscription.ended_at * 1000, periodEnd) : periodEnd;
		default:
			return null;
	}
}

/* ----- Venue listing (the only writes billing makes to venues) ----- */

/**
 * Recomputes the venue's listing from its subscriptions in `mode` ({@link listingMode}; -1: none count):
 * listing_active_until = the latest entitlement; listing_status 'active' while that is in the future,
 * else 'inactive'. A comped listing stays comped (un-comping falls back to listing_active_until).
 */
export function recomputeListingStatement(db: D1Database, venueId: string, mode: number, now = Date.now()): D1PreparedStatement {
	return db.prepare(`
		UPDATE venues SET
			listing_active_until = (SELECT MAX(entitled_until) FROM venue_subscriptions WHERE venue_id = ? AND livemode = ?),
			listing_status = CASE WHEN listing_status = 'comped' THEN 'comped'
				WHEN COALESCE((SELECT MAX(entitled_until) FROM venue_subscriptions WHERE venue_id = ? AND livemode = ?), 0) > ? THEN 'active'
				ELSE 'inactive' END
		WHERE id = ?
	`).bind(venueId, mode, venueId, mode, now, venueId);
}

function subscriptionValues(subscription: StripeSubscription) {
	const status = normaliseStatus(subscription.status);
	return {
		status,
		currentPeriodEnd: periodEndMs(subscription),
		cancelAtPeriodEnd: !isEnded(status) &&
			(subscription.cancel_at_period_end === true || typeof subscription.cancel_at === "number") ? 1 : 0,
		entitledUntil: entitledUntil(subscription),
	};
}

/** Stores fresh Stripe state on a row — never on a row that has already ended (terminal statuses). */
function updateRowStatement(db: D1Database, rowId: string, subscription: StripeSubscription, now: number,
	extra: { endedReason?: SubscriptionEndedReason; refund?: RefundStatus } = {}): D1PreparedStatement {
	const values = subscriptionValues(subscription);
	return db.prepare(`UPDATE venue_subscriptions SET status = ?, current_period_end = ?, cancel_at_period_end = ?, entitled_until = ?,
			ended_reason = COALESCE(?, ended_reason), refund_status = COALESCE(?, refund_status), updated_at = ?
		WHERE id = ? AND status NOT IN ${ENDED_SQL}`)
		.bind(values.status, values.currentPeriodEnd, values.cancelAtPeriodEnd, values.entitledUntil,
			extra.endedReason ?? null, extra.refund ?? null, now, rowId);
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

const priceMatches = (price: StripePrice) => price.active === true && price.unit_amount === LISTING_PRICE_PENCE_PER_MONTH &&
	price.currency === "gbp" && price.recurring?.interval === "month" && (price.recurring.interval_count ?? 1) === 1;

/**
 * The listing Price id: an ACTIVE matching price with our lookup key, or a new one (with its Product)
 * that takes the lookup key over (`transfer_lookup_key`) from any archived or mismatched price.
 */
export async function listingPriceId(config: StripeConfig): Promise<string> {
	const cacheKey = `${config.secretKey}\n${LISTING_PRICE_LOOKUP_KEY}`;
	const cached = priceCache.get(cacheKey);
	if (cached) return cached;
	// No `active` filter: an archived price still holds the key and must be transferred, not ignored.
	const found = await stripeRequest<{ data: StripePrice[] }>(config, "GET", "/prices", { lookup_keys: [LISTING_PRICE_LOOKUP_KEY], limit: 10 });
	let price = found.data.find(priceMatches);
	if (!price) {
		if (found.data.length) console.warn("billing: the price with our lookup key is archived or different; creating a new one");
		price = await stripeRequest<StripePrice>(config, "POST", "/prices", {
			currency: "gbp",
			unit_amount: LISTING_PRICE_PENCE_PER_MONTH,
			recurring: { interval: "month" },
			lookup_key: LISTING_PRICE_LOOKUP_KEY,
			transfer_lookup_key: true,
			product_data: { name: LISTING_PRODUCT_NAME },
			metadata: { app: "christmasdo" },
		}, { idempotencyKey: `price-${LISTING_PRICE_LOOKUP_KEY}-${crypto.randomUUID()}` });
	}
	priceCache.set(cacheKey, price.id);
	return price.id;
}

async function findCustomerId(db: D1Database, userId: string, config: StripeConfig): Promise<string | null> {
	return db.prepare("SELECT stripe_customer_id FROM billing_customers WHERE user_id = ? AND livemode = ?")
		.bind(userId, modeOf(config)).first<string>("stripe_customer_id");
}

/** The account's Stripe customer in this mode, created on first checkout (one per account per mode). */
async function ensureCustomer(db: D1Database, config: StripeConfig, user: SessionUser): Promise<string> {
	const existing = await findCustomerId(db, user.id, config);
	if (existing) return existing;
	const customer = await stripeRequest<{ id: string }>(config, "POST", "/customers", {
		email: user.email,
		metadata: { user_id: user.id, app: "christmasdo" },
	}, { idempotencyKey: `customer-${user.id}-${config.livemode ? "live" : "test"}` });
	// A concurrent first checkout may have stored one already: keep that one.
	await db.prepare(`INSERT INTO billing_customers (user_id, livemode, stripe_customer_id, created_at) VALUES (?, ?, ?, ?)
		ON CONFLICT (user_id, livemode) DO NOTHING`).bind(user.id, modeOf(config), customer.id, Date.now()).run();
	return (await findCustomerId(db, user.id, config)) ?? customer.id;
}

/* ----- Cancelling and refunding ----- */

/** Cancels a subscription now (no proration); an already-ended one is returned as it is. */
async function cancelNow(config: StripeConfig, subscriptionId: string): Promise<StripeSubscription> {
	try {
		return await stripeRequest<StripeSubscription>(config, "DELETE", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
	} catch (error) {
		const current = await stripeRequest<StripeSubscription>(config, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
		if (isEnded(current.status)) return current;
		throw error;
	}
}

/** Refunds the subscription's latest paid invoice in full (best effort; never throws). */
async function refundLatestInvoice(config: StripeConfig, subscription: StripeSubscription): Promise<RefundStatus> {
	const invoiceId = idOf(subscription.latest_invoice);
	if (!invoiceId) return "not_needed";
	try {
		const path = `/invoices/${encodeURIComponent(invoiceId)}`;
		// `payments` is expandable from API 2025-03-31; older versions carry payment_intent/charge directly.
		const invoice = await stripeRequest<StripeInvoice>(config, "GET", path, { expand: ["payments"] })
			.catch(() => stripeRequest<StripeInvoice>(config, "GET", path));
		if (!invoice.amount_paid) return "not_needed";
		const payments = invoice.payments?.data ?? [];
		const paymentIntent = idOf(invoice.payment_intent) ?? payments.map((item) => idOf(item.payment?.payment_intent)).find(Boolean);
		const charge = idOf(invoice.charge) ?? payments.map((item) => idOf(item.payment?.charge)).find(Boolean);
		if (!paymentIntent && !charge) return "failed";
		await stripeRequest(config, "POST", "/refunds", paymentIntent ? { payment_intent: paymentIntent } : { charge },
			{ idempotencyKey: `refund-${subscription.id}` });
		return "refunded";
	} catch (error) {
		// A retry after the idempotency key expired (24 h) finds the charge already refunded.
		if (error instanceof StripeError && error.code === "charge_already_refunded") return "refunded";
		console.error("billing: refund failed", error instanceof StripeError ? error.status : "", error instanceof StripeError ? error.code ?? "" : "");
		return "failed";
	}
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

/** True when the venue has a subscription that hasn't ended (in this mode), other than `exceptId`. */
async function hasCurrentSubscription(db: D1Database, venueId: string, livemode: number, exceptId = ""): Promise<boolean> {
	return !!(await db.prepare(`SELECT 1 AS ok FROM venue_subscriptions WHERE venue_id = ? AND livemode = ? AND status NOT IN ${ENDED_SQL}
		AND stripe_subscription_id <> ? LIMIT 1`).bind(venueId, livemode, exceptId).first());
}

/**
 * Before an open checkout is given up locally, asks Stripe: a session that was paid while its webhook
 * is still on the way is linked now (so the venue never gets a second subscription); an open one is
 * expired at Stripe.
 */
async function settleStaleCheckout(db: D1Database, config: StripeConfig, row: CheckoutRow): Promise<void> {
	if (row.stripe_session_id && row.livemode === modeOf(config)) {
		const path = `/checkout/sessions/${encodeURIComponent(row.stripe_session_id)}`;
		const session = await stripeRequest<StripeCheckoutSession>(config, "POST", `${path}/expire`)
			.catch(() => stripeRequest<StripeCheckoutSession>(config, "GET", path));
		if (session.status === "complete") await completeCheckout(db, config, session);
	}
	await db.prepare("UPDATE billing_checkouts SET status = 'expired' WHERE id = ? AND status = 'open'").bind(row.id).run();
}

/**
 * Starts a listing: a Stripe Checkout Session (subscription, one line item) for the venue, returning
 * its URL. Refused (409) while the venue has a current subscription or is comped/rejected. Two clicks
 * share one session (one open checkout per venue, race-safe by a unique index).
 */
export async function startCheckout(c: Context<AppEnv>, venue: VenueRow, user: SessionUser): Promise<string> {
	const config = requireStripe(c);
	const db = requireDb(c);
	const livemode = modeOf(config);
	const now = Date.now();
	const alreadySubscribed = () => apiError(409, "This venue already has a listing subscription. Use “Manage billing” to change or cancel it.");
	if (venue.listing_status === "comped") throw apiError(409, "This venue is listed free of charge, so there's nothing to pay.");
	if (venue.status === "rejected") throw apiError(409, "This venue wasn't approved, so it can't be listed. Send it for review again first.");
	if (await hasCurrentSubscription(db, venue.id, livemode)) throw alreadySubscribed();
	const open = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE venue_id = ? AND status = 'open'`).bind(venue.id).first<CheckoutRow>();
	if (open && (open.expires_at <= now || open.livemode !== livemode)) {
		try {
			await settleStaleCheckout(db, config, open);
		} catch (error) {
			throw stripeFailure(error, "stale checkout check");
		}
		if (await hasCurrentSubscription(db, venue.id, livemode)) throw alreadySubscribed();
	} else if (open) {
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
			// Cards only (no bank debits or wallets with delayed confirmation): payment is known at once.
			payment_method_types: ["card"],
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
		throw apiError(502, PROVIDER_DOWN);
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

/** synced: stored · ignored: not ours · cancelled: payer/venue gone (cancelled, refunded) · duplicate: the venue already had one (cancelled, refunded). */
export type SyncResult = "synced" | "ignored" | "cancelled" | "duplicate";

/**
 * Re-reads the subscription from Stripe and stores it. A subscription we don't know yet is linked to
 * its venue only through our checkout row (`checkout`, or the one `metadata.checkout_id` names) and
 * only when its customer is the one that checkout was created for. It is cancelled at once and its
 * payment refunded when the venue already has a current subscription (a second checkout paid), or when
 * the payer's account or the venue has gone. Throws on Stripe failures (the webhook answers 500 so
 * Stripe retries).
 */
export async function syncSubscription(db: D1Database, config: StripeConfig, subscriptionId: string, checkout?: CheckoutRow): Promise<SyncResult> {
	if (!/^sub_\w{1,250}$/.test(subscriptionId)) return "ignored";
	const subscription = await stripeRequest<StripeSubscription>(config, "GET", `/subscriptions/${encodeURIComponent(subscriptionId)}`);
	const customerId = idOf(subscription.customer);
	const now = Date.now();
	const mode = listingMode(config);
	const findRow = () => db.prepare(`SELECT id, venue_id, user_id, stripe_customer_id, ended_reason, refund_status FROM venue_subscriptions
		WHERE stripe_subscription_id = ?`).bind(subscription.id).first<SubscriptionRow>();
	const existing = await findRow();

	if (existing) {
		if (existing.stripe_customer_id !== customerId) {
			console.warn("billing: subscription customer changed; ignored");
			return "ignored";
		}
		let reason = existing.ended_reason === "duplicate" || existing.ended_reason === "payer_gone" ? existing.ended_reason : null;
		if (!reason && existing.user_id === null && !isEnded(subscription.status)) {
			// The payer's account was deleted while this was being set up: nobody can use or manage it. The
			// label is stored BEFORE calling Stripe, so a failure part-way keeps it and the retry finishes.
			reason = "payer_gone";
			await db.prepare("UPDATE venue_subscriptions SET ended_reason = 'payer_gone' WHERE id = ? AND ended_reason IS NULL").bind(existing.id).run();
		}
		return applyStripeState(db, config, existing, subscription, reason, mode, now);
	}

	let link = checkout;
	const pointer = subscription.metadata?.checkout_id;
	if (!link && isValidUuid(pointer)) {
		link = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE id = ?`).bind(pointer.toLowerCase()).first<CheckoutRow>() ?? undefined;
	}
	if (!link || link.stripe_customer_id !== customerId || link.livemode !== modeOf(config) ||
		(link.stripe_subscription_id !== null && link.stripe_subscription_id !== subscription.id)) {
		console.warn("billing: subscription not started through our checkout; ignored");
		return "ignored";
	}
	let endedReason: SubscriptionEndedReason | null = null;
	if (!isEnded(subscription.status)) {
		if (!link.user_id || !link.venue_id) endedReason = "payer_gone";
		else if (await hasCurrentSubscription(db, link.venue_id, link.livemode, subscription.id)) endedReason = "duplicate";
	}
	// The row (with its label) is stored first; cancelling and refunding follow in applyStripeState, so a
	// Stripe failure part-way leaves a labelled row that the retry (the existing-row path) finishes.
	const values = subscriptionValues(subscription);
	await db.batch([
		db.prepare(`INSERT INTO venue_subscriptions (id, venue_id, user_id, livemode, stripe_customer_id, stripe_subscription_id, status,
				current_period_end, cancel_at_period_end, entitled_until, ended_reason, refund_status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT (stripe_subscription_id) DO UPDATE SET status = excluded.status, current_period_end = excluded.current_period_end,
				cancel_at_period_end = excluded.cancel_at_period_end, entitled_until = excluded.entitled_until,
				ended_reason = COALESCE(excluded.ended_reason, venue_subscriptions.ended_reason),
				refund_status = COALESCE(excluded.refund_status, venue_subscriptions.refund_status), updated_at = excluded.updated_at
			WHERE venue_subscriptions.status NOT IN ${ENDED_SQL}`)
			.bind(crypto.randomUUID(), link.venue_id, link.user_id, link.livemode, link.stripe_customer_id, subscription.id, values.status,
				values.currentPeriodEnd, values.cancelAtPeriodEnd, values.entitledUntil, endedReason, null, now, now),
		db.prepare("UPDATE billing_checkouts SET status = 'complete', stripe_subscription_id = ? WHERE id = ?").bind(subscription.id, link.id),
		...(link.venue_id && !endedReason ? [recomputeListingStatement(db, link.venue_id, mode, now)] : []),
	]);
	if (!endedReason) return "synced";
	const row = await findRow();
	return row ? applyStripeState(db, config, row, subscription, endedReason, mode, now) : "ignored";
}

interface SubscriptionRow {
	id: string;
	venue_id: string | null;
	user_id: string | null;
	stripe_customer_id: string;
	ended_reason: SubscriptionEndedReason | null;
	refund_status: RefundStatus | null;
}

/**
 * Stores Stripe's state on our row. For a subscription WE end (`reason` duplicate / payer_gone) it first
 * cancels it (if still running) and refunds its latest invoice once (idempotent per subscription; an
 * already-refunded charge counts as refunded) — so a retry after any failure completes the job.
 */
async function applyStripeState(db: D1Database, config: StripeConfig, row: SubscriptionRow, subscription: StripeSubscription,
	reason: SubscriptionEndedReason | null, mode: number, now: number): Promise<SyncResult> {
	let refund: RefundStatus | null = null;
	if (reason === "duplicate" || reason === "payer_gone") {
		if (!isEnded(subscription.status)) {
			console.warn(`billing: cancelling and refunding a subscription (${reason})`);
			subscription = await cancelNow(config, subscription.id);
		}
		if (row.refund_status === null) refund = await refundLatestInvoice(config, subscription);
	}
	await db.batch([
		updateRowStatement(db, row.id, subscription, now),
		...(refund ? [db.prepare("UPDATE venue_subscriptions SET refund_status = ? WHERE id = ? AND refund_status IS NULL").bind(refund, row.id)] : []),
		...(row.venue_id ? [recomputeListingStatement(db, row.venue_id, mode, now)] : []),
	]);
	if (reason === "duplicate") return "duplicate";
	return reason === "payer_gone" ? "cancelled" : "synced";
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

const syncStatus: Record<SyncResult, CheckoutSyncStatus> = { synced: "complete", duplicate: "duplicate", cancelled: "cancelled", ignored: "pending" };

/**
 * The success page's "check now": if the caller's checkout has completed at Stripe — even one we had
 * already given up on locally — link it without waiting for the webhook (same code path).
 */
export async function syncCheckoutSession(c: Context<AppEnv>, user: SessionUser, sessionId: string): Promise<CheckoutSyncStatus> {
	const config = requireStripe(c);
	const db = requireDb(c);
	const row = await db.prepare(`SELECT ${CHECKOUT_COLUMNS} FROM billing_checkouts WHERE stripe_session_id = ? AND user_id = ?`)
		.bind(sessionId, user.id).first<CheckoutRow>();
	if (!row) throw apiError(404, "We couldn't find that payment.");
	if (row.status === "complete" && row.stripe_subscription_id) {
		const stored = await db.prepare("SELECT ended_reason FROM venue_subscriptions WHERE stripe_subscription_id = ?")
			.bind(row.stripe_subscription_id).first<{ ended_reason: SubscriptionEndedReason | null }>();
		if (stored) return stored.ended_reason === "duplicate" ? "duplicate" : stored.ended_reason ? "cancelled" : "complete";
	}
	try {
		const session = await stripeRequest<StripeCheckoutSession>(config, "GET", `/checkout/sessions/${encodeURIComponent(sessionId)}`);
		if (session.status === "complete") return syncStatus[await completeCheckout(db, config, session)];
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

/* ----- Admin changes: comp / reject ----- */

/**
 * A site admin comping or rejecting a venue whose listing someone pays for: the subscription is set to
 * cancel at the end of the period (no refund; the payer keeps what they paid for) and marked with the
 * reason, which the payer sees on /business. Without `confirmed` it throws 409 naming the payer, so the
 * admin confirms first. Nothing to do (no current, renewing subscription) → returns quietly.
 */
export async function endListingForAdminChange(c: Context<AppEnv>, venueId: string, reason: "comped" | "rejected", confirmed: boolean): Promise<void> {
	const db = requireDb(c);
	const { results } = await db.prepare(`
		SELECT s.id, s.stripe_subscription_id, s.livemode, s.current_period_end, u.email
		FROM venue_subscriptions s LEFT JOIN users u ON u.id = s.user_id
		WHERE s.venue_id = ? AND s.status NOT IN ${ENDED_SQL} AND s.cancel_at_period_end = 0 ORDER BY s.created_at LIMIT 10
	`).bind(venueId).all<{ id: string; stripe_subscription_id: string; livemode: number; current_period_end: number | null; email: string | null }>();
	if (results.length === 0) return;
	if (!confirmed) {
		const payers = results.map((row) => `${row.email ?? "a deleted account"}${row.current_period_end ? ` (paid to ${new Date(row.current_period_end).toISOString().slice(0, 10)})` : ""}`);
		throw apiError(409, `This venue's listing is paid for by ${payers.join(", ")}. ${reason === "comped" ? "Comping" : "Rejecting"} it stops ` +
			"that subscription renewing: it ends at the close of the paid period, with no refund. Confirm to go ahead.");
	}
	const config = stripeConfig(c.env);
	if (!config) throw apiError(503, BILLING_NOT_CONFIGURED);
	const now = Date.now();
	const statements: D1PreparedStatement[] = [];
	for (const row of results) {
		if (row.livemode !== modeOf(config)) {
			statements.push(db.prepare(`UPDATE venue_subscriptions SET status = 'canceled', cancel_at_period_end = 0, entitled_until = ?, ended_reason = ?, updated_at = ?
				WHERE id = ? AND status NOT IN ${ENDED_SQL}`).bind(now, reason, now, row.id));
			continue;
		}
		let subscription: StripeSubscription;
		try {
			subscription = await stripeRequest<StripeSubscription>(config, "POST", `/subscriptions/${encodeURIComponent(row.stripe_subscription_id)}`,
				{ cancel_at_period_end: true });
		} catch (error) {
			throw stripeFailure(error, "admin cancel at period end");
		}
		statements.push(updateRowStatement(db, row.id, subscription, now, { endedReason: reason }));
	}
	statements.push(recomputeListingStatement(db, venueId, listingMode(config), now));
	await db.batch(statements);
}

/* ----- Account deletion ----- */

/**
 * Deleting an account stops everything it pays for: open checkouts are expired, every current
 * subscription the account pays for — or of a venue deleted with the account — is cancelled at once
 * (no proration), and its Stripe customer is deleted. Venues it no longer pays for are unaffected
 * (another payer's listing continues). Runs AFTER the organiser/last-admin checks and BEFORE the deletion
 * batch; throws 503 when Stripe isn't configured or can't be reached, so an account is never deleted
 * while it is still being charged. A payment that completes in the remaining window is cancelled and
 * refunded by {@link syncSubscription} (its payer no longer exists).
 */
export async function cancelBillingForAccountDeletion(c: Context<AppEnv>, userId: string): Promise<void> {
	const db = requireDb(c);
	const [checkouts, subscriptions, customers] = await Promise.all([
		db.prepare("SELECT id, stripe_session_id, livemode FROM billing_checkouts WHERE user_id = ? AND status = 'open'").bind(userId)
			.all<{ id: string; stripe_session_id: string | null; livemode: number }>(),
		db.prepare(`SELECT id, venue_id, stripe_subscription_id, livemode FROM venue_subscriptions WHERE status NOT IN ${ENDED_SQL}
			AND (user_id = ? OR venue_id IN (SELECT id FROM venues WHERE ${ACCOUNT_DELETION_VENUES_SQL}))`).bind(userId, userId, userId)
			.all<{ id: string; venue_id: string | null; stripe_subscription_id: string; livemode: number }>(),
		db.prepare("SELECT stripe_customer_id, livemode FROM billing_customers WHERE user_id = ?").bind(userId)
			.all<{ stripe_customer_id: string; livemode: number }>(),
	]);
	const config = stripeConfig(c.env);
	if (checkouts.results.length === 0 && subscriptions.results.length === 0 && (!config || customers.results.length === 0)) return;
	const unavailable = "We couldn't cancel your venue listing payments just now, so your account hasn't been deleted. Please try again later.";
	if (!config) throw apiError(503, unavailable);
	const livemode = modeOf(config);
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
	const failed = (error: unknown, action: string) => {
		if (error instanceof StripeError) {
			console.error(`billing: ${action} on account deletion failed`, error.status, error.code ?? "");
			return apiError(503, unavailable);
		}
		return error;
	};
	for (const row of subscriptions.results) {
		if (row.livemode === livemode) {
			try {
				statements.push(updateRowStatement(db, row.id, await cancelNow(config, row.stripe_subscription_id), now));
			} catch (error) {
				throw failed(error, "cancel");
			}
		} else {
			// The other mode's key isn't configured (e.g. a leftover test subscription after going live).
			statements.push(db.prepare(`UPDATE venue_subscriptions SET status = 'canceled', cancel_at_period_end = 0, entitled_until = ?, updated_at = ?
				WHERE id = ? AND status NOT IN ${ENDED_SQL}`).bind(now, now, row.id));
		}
		if (row.venue_id) venues.add(row.venue_id);
	}
	// GDPR: remove the customer (and its stored card) from Stripe; invoices stay in Stripe's records.
	for (const customer of customers.results) {
		if (customer.livemode !== livemode) continue;
		try {
			await stripeRequest(config, "DELETE", `/customers/${encodeURIComponent(customer.stripe_customer_id)}`);
		} catch (error) {
			if (!(error instanceof StripeError && error.status === 404)) throw failed(error, "customer delete");
		}
		// Forget it here too (in the same batch), so an account deletion that aborts after this point never
		// keeps a deleted Stripe customer id: the next checkout creates a fresh customer.
		statements.push(db.prepare("DELETE FROM billing_customers WHERE user_id = ? AND livemode = ? AND stripe_customer_id = ?")
			.bind(userId, livemode, customer.stripe_customer_id));
	}
	for (const venueId of venues) statements.push(recomputeListingStatement(db, venueId, listingMode(config), now));
	await db.batch(statements);
}

/* ----- Reads ----- */

/** GET /api/billing for the signed-in account. */
export async function billingOverview(c: Context<AppEnv>, user: SessionUser): Promise<BillingOverviewDto> {
	const config = stripeConfig(c.env);
	const base = {
		configured: !!config,
		testMode: !!config && !config.livemode,
		testListingsLive: !!config && !config.livemode && config.testListingsLive,
		pricePencePerMonth: LISTING_PRICE_PENCE_PER_MONTH,
	};
	if (!config) return { ...base, hasBillingAccount: false, subscriptions: [] };
	const db = requireDb(c);
	const [customer, rows] = await Promise.all([
		findCustomerId(db, user.id, config),
		db.prepare(`
			SELECT s.venue_id, v.name AS venue_name, s.status, s.current_period_end, s.cancel_at_period_end, s.user_id, s.ended_reason,
				EXISTS (SELECT 1 FROM venue_managers pm WHERE pm.venue_id = s.venue_id AND pm.user_id = s.user_id) AS payer_manages
			FROM venue_subscriptions s LEFT JOIN venues v ON v.id = s.venue_id
			WHERE s.livemode = ? AND s.status NOT IN ${ENDED_SQL} AND s.venue_id IS NOT NULL
				AND (s.user_id = ? OR s.venue_id IN (SELECT venue_id FROM venue_managers WHERE user_id = ?))
			ORDER BY s.created_at DESC LIMIT 100
		`).bind(modeOf(config), user.id, user.id).all<{
			venue_id: string; venue_name: string | null; status: SubscriptionStatus; current_period_end: number | null;
			cancel_at_period_end: number; user_id: string | null; ended_reason: SubscriptionEndedReason | null; payer_manages: number;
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
			paidByCurrentManager: row.payer_manages === 1,
			// Only while it is actually set to end: if renewal is turned back on later, the label no longer applies.
			endingReason: row.cancel_at_period_end === 1 && (row.ended_reason === "comped" || row.ended_reason === "rejected") ? row.ended_reason : null,
		})),
	};
}

/** SQL expression (JSON or NULL): the venue's current subscription, else its latest, for site admins. */
export function adminBillingSql(alias = "v"): string {
	return `(SELECT json_object('status', s.status, 'currentPeriodEnd', s.current_period_end, 'cancelAtPeriodEnd', s.cancel_at_period_end,
		'livemode', s.livemode, 'payerEmail', pu.email, 'endedReason', s.ended_reason, 'refundStatus', s.refund_status,
		'payerManagesVenue', EXISTS (SELECT 1 FROM venue_managers pm WHERE pm.venue_id = s.venue_id AND pm.user_id = s.user_id),
		'duplicates', (SELECT COUNT(*) FROM venue_subscriptions d WHERE d.venue_id = s.venue_id AND d.ended_reason = 'duplicate'))
		FROM venue_subscriptions s LEFT JOIN users pu ON pu.id = s.user_id
		WHERE s.venue_id = ${alias}.id ORDER BY (s.status NOT IN ${ENDED_SQL}) DESC, s.created_at DESC LIMIT 1)`;
}

export function adminBillingDto(json: string | null): AdminVenueBillingDto | null {
	if (!json) return null;
	const row = JSON.parse(json) as {
		status: SubscriptionStatus; currentPeriodEnd: number | null; cancelAtPeriodEnd: number; livemode: number; payerEmail: string | null;
		payerManagesVenue: number; endedReason: SubscriptionEndedReason | null; refundStatus: RefundStatus | null; duplicates: number;
	};
	return {
		status: row.status,
		currentPeriodEnd: row.currentPeriodEnd,
		cancelAtPeriodEnd: row.cancelAtPeriodEnd === 1,
		testMode: row.livemode === 0,
		payerEmail: row.payerEmail,
		payerManagesVenue: row.payerManagesVenue === 1,
		endedReason: row.endedReason,
		refundStatus: row.refundStatus,
		duplicates: row.duplicates,
	};
}
