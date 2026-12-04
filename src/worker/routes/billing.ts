/**
 * Venue listing billing (Stripe; lib/billing.ts). Two route modules:
 *
 * `billingRoutes`, mounted at /api/billing (signed-in accounts):
 *   GET   /                              BillingOverviewDto: configured/test mode, price, the caller's current
 *                                        subscriptions (venues they manage or pay for)
 *   POST  /venues/:venueId/checkout      venue managers: { url } of a Stripe Checkout Session ("Start listing")
 *   POST  /checkouts/sync                { sessionId } the success page links a completed checkout at once
 *   POST  /portal                        { venueId? } → { url } of the Stripe Billing Portal (return to that venue)
 *
 * `stripeWebhookRoutes`, mounted at /api/stripe:
 *   POST  /webhook                       Stripe events, verified by the Stripe-Signature header. The ONLY
 *                                        path exempt from the CSRF middleware (index.ts STRIPE_WEBHOOK_PATH).
 *
 * Every billing endpoint answers 503 "Billing isn't set up yet" until STRIPE_SECRET_KEY and
 * STRIPE_WEBHOOK_SECRET are set; comped listings work regardless.
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { requireUser } from "../lib/auth.ts";
import {
	billingOverview, handleStripeEvent, recordEventStatements, requireStripe, startCheckout, startPortal, syncCheckoutSession, type StripeEvent,
} from "../lib/billing.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { StripeError, verifyStripeSignature } from "../lib/stripe.ts";
import { isValidUuid } from "../lib/validation.ts";
import { requireVenueManager } from "../lib/venues.ts";

export const billingRoutes = new Hono<AppEnv>();

billingRoutes.get("/", async (c) => {
	const user = await requireUser(c);
	const overview = await billingOverview(c, user);
	noStore(c);
	return c.json(overview);
});

billingRoutes.post("/venues/:venueId/checkout", async (c) => {
	const { venue, user } = await requireVenueManager(c, c.req.param("venueId"));
	const url = await startCheckout(c, venue, user);
	noStore(c);
	return c.json({ url });
});

billingRoutes.post("/checkouts/sync", async (c) => {
	const user = await requireUser(c);
	requireStripe(c);
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["sessionId"]);
	if (typeof body.sessionId !== "string" || !/^cs_\w{1,250}$/.test(body.sessionId)) throw apiError(400, "That payment reference is invalid.");
	const status = await syncCheckoutSession(c, user, body.sessionId);
	noStore(c);
	return c.json({ status });
});

billingRoutes.post("/portal", async (c) => {
	const user = await requireUser(c);
	requireStripe(c);
	let returnPath = "/business";
	if (c.req.header("Content-Length") !== "0" && c.req.raw.body !== null) {
		const body = await readJsonObject(c, { maxBytes: 1024 });
		rejectUnknownKeys(body, ["venueId"]);
		if (body.venueId !== undefined) {
			if (!isValidUuid(body.venueId)) throw apiError(400, "This venue link is invalid.");
			returnPath = `/business/venues/${body.venueId.toLowerCase()}`;
		}
	}
	const url = await startPortal(c, user, returnPath);
	noStore(c);
	return c.json({ url });
});

/* ----- Webhook ----- */

/** Stripe events are small; anything bigger isn't from Stripe. */
const MAX_WEBHOOK_BYTES = 512 * 1024;

export const stripeWebhookRoutes = new Hono<AppEnv>();

stripeWebhookRoutes.post("/webhook", async (c) => {
	const config = requireStripe(c);
	const db = requireDb(c);
	if (Number(c.req.header("Content-Length") || 0) > MAX_WEBHOOK_BYTES) throw apiError(413, "Request body is too large.");
	const raw = new Uint8Array(await c.req.arrayBuffer());
	if (raw.length > MAX_WEBHOOK_BYTES) throw apiError(413, "Request body is too large.");
	if (!(await verifyStripeSignature(c.req.header("Stripe-Signature"), raw, config.webhookSecret))) {
		throw apiError(400, "Invalid signature.");
	}
	let event: StripeEvent;
	try {
		event = JSON.parse(new TextDecoder().decode(raw)) as StripeEvent;
	} catch {
		throw apiError(400, "Request body must be valid JSON.");
	}
	if (!event || typeof event.id !== "string" || !/^evt_\w{1,250}$/.test(event.id) || typeof event.type !== "string" ||
		!event.data || typeof event.data.object !== "object" || event.data.object === null) {
		throw apiError(400, "That isn't a Stripe event.");
	}
	const seen = await db.prepare("SELECT 1 AS ok FROM stripe_events WHERE id = ?").bind(event.id).first();
	if (seen) return c.json({ received: true, duplicate: true });
	// Processing re-reads state from Stripe and is idempotent, so a concurrent duplicate is harmless.
	// A failure answers 500 (Stripe retries) and the event is not recorded.
	let result: Awaited<ReturnType<typeof handleStripeEvent>>;
	try {
		result = await handleStripeEvent(db, config, event);
	} catch (error) {
		if (!(error instanceof StripeError)) throw error;
		console.error("billing: webhook processing failed; Stripe will retry", event.type, error.status, error.code ?? "");
		throw apiError(500, "Couldn't process the event. Please retry.");
	}
	await db.batch(recordEventStatements(db, event));
	return c.json({ received: true, result });
});
