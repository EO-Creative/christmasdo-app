/**
 * A fake Stripe API for Worker tests (no network). Install it around a test:
 *
 *   const stripe = fakeStripe();
 *   await stripe.run(async () => { ... app.request(..., { DB, ...STRIPE_ENV }) ... });
 *   const subscription = stripe.complete(sessionId);          // the customer paid on Stripe's page
 *   await postWebhook(DB, stripeEvent("checkout.session.completed", stripe.state.sessions.get(sessionId)));
 *
 * Implements only what lib/billing.ts calls: prices (lookup, create), customers (create, delete),
 * checkout sessions (create, retrieve, expire), subscriptions (retrieve, update, cancel), invoices,
 * refunds and billing portal sessions. Every call is recorded in `state.calls`;
 * `state.failWhen = (method, path) => boolean` makes matching calls fail.
 */
import { createHmac } from "node:crypto";
import app from "../index.ts";

export const STRIPE_SECRET_KEY = "sk_test_fakeKey123";
export const STRIPE_LIVE_SECRET_KEY = "sk_live_fakeKey789";
export const STRIPE_WEBHOOK_SECRET = "whsec_testSecret456";
/** Test keys with test listings allowed to go live (as in local development). */
export const STRIPE_ENV = { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, BILLING_TEST_LISTINGS_LIVE: "true" };
/** Test keys as production would run them before going live: test payments never make listings public. */
export const STRIPE_TEST_ONLY_ENV = { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET };
/** Live keys. */
export const STRIPE_LIVE_ENV = { STRIPE_SECRET_KEY: STRIPE_LIVE_SECRET_KEY, STRIPE_WEBHOOK_SECRET };

const DAY_S = 24 * 60 * 60;
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** Nested object from Stripe-style bracketed form keys (`a[b][0][c]=1`). */
export function decodeStripeForm(params) {
	const root = {};
	for (const [key, value] of params) {
		const parts = key.replace(/\]/g, "").split("[");
		let node = root;
		parts.forEach((part, index) => {
			if (index === parts.length - 1) node[part] = value;
			else node = node[part] ??= {};
		});
	}
	return root;
}

export function fakeStripe() {
	let counter = 0;
	const nextId = (prefix) => `${prefix}_test${(counter += 1).toString().padStart(6, "0")}`;
	const state = {
		prices: [],
		customers: new Map(),
		sessions: new Map(),
		subscriptions: new Map(),
		invoices: new Map(),
		refunds: [],
		calls: [],
		failWhen: undefined,
		portalConfigured: true,
		/** Old API versions: invoices can't expand `payments` and carry payment_intent directly. */
		legacyInvoices: false,
	};
	const error = (status, message, extra = {}) => Response.json({ error: { message, type: "invalid_request_error", ...extra } }, { status });

	/** A paid invoice for a subscription's period (becomes its latest_invoice). */
	function invoiceFor(subscription, amount = 1000) {
		const id = nextId("in");
		const paymentIntent = nextId("pi");
		const invoice = {
			id, object: "invoice", amount_paid: amount, status: amount ? "paid" : "open",
			parent: { subscription_details: { subscription: subscription.id } }, paymentIntent,
		};
		state.invoices.set(id, invoice);
		subscription.latest_invoice = id;
		return invoice;
	}

	async function handle(input, init = {}) {
		const url = new URL(String(input));
		if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch ${url}`);
		const method = init.method ?? "GET";
		const headers = new Headers(init.headers);
		const params = new URLSearchParams(method === "POST" ? init.body ?? "" : url.search);
		const body = decodeStripeForm(params);
		const path = url.pathname.replace(/^\/v1/, "");
		state.calls.push({ method, path, body, idempotencyKey: headers.get("Idempotency-Key"), authorization: headers.get("Authorization") });
		const auth = headers.get("Authorization");
		if (auth !== `Bearer ${STRIPE_SECRET_KEY}` && auth !== `Bearer ${STRIPE_LIVE_SECRET_KEY}`) return error(401, "Invalid API Key provided.");
		if (state.failWhen?.(method, path)) return Response.json({ error: { message: "Stripe is down", type: "api_error" } }, { status: 500 });

		if (method === "GET" && path === "/prices") {
			const keys = Object.values(body.lookup_keys ?? {});
			return Response.json({
				object: "list",
				data: state.prices.filter((price) => keys.includes(price.lookup_key) && (body.active === undefined || String(price.active) === body.active)),
			});
		}
		if (method === "POST" && path === "/prices") {
			const holders = state.prices.filter((other) => other.lookup_key === body.lookup_key);
			if (holders.length && body.transfer_lookup_key !== "true") return error(400, "A price already uses that lookup key.");
			for (const other of holders) other.lookup_key = null;
			const price = {
				id: nextId("price"), object: "price", active: true, currency: body.currency, unit_amount: Number(body.unit_amount),
				recurring: { interval: body.recurring.interval, interval_count: 1 }, lookup_key: body.lookup_key, product: nextId("prod"),
			};
			state.prices.push(price);
			return Response.json(price);
		}
		if (method === "POST" && path === "/customers") {
			const customer = { id: nextId("cus"), object: "customer", email: body.email, metadata: body.metadata ?? {} };
			state.customers.set(customer.id, customer);
			return Response.json(customer);
		}
		let match = /^\/customers\/([^/]+)$/.exec(path);
		if (match && method === "DELETE") {
			const id = decodeURIComponent(match[1]);
			if (!state.customers.delete(id)) return error(404, "No such customer", { code: "resource_missing" });
			for (const subscription of state.subscriptions.values()) {
				if (subscription.customer === id && subscription.status !== "canceled") Object.assign(subscription, { status: "canceled", ended_at: nowSeconds() });
			}
			return Response.json({ id, object: "customer", deleted: true });
		}
		if (method === "POST" && path === "/checkout/sessions") {
			if (!state.customers.has(body.customer)) return error(400, `No such customer: '${body.customer}'`, { code: "resource_missing" });
			const id = nextId("cs");
			const session = {
				id, object: "checkout.session", mode: body.mode, status: "open", customer: body.customer, subscription: null,
				client_reference_id: body.client_reference_id, metadata: body.metadata ?? {}, url: `https://checkout.stripe.com/c/pay/${id}`,
				success_url: body.success_url, cancel_url: body.cancel_url, expires_at: Number(body.expires_at),
				line_items: body.line_items, subscription_data: body.subscription_data ?? {},
			};
			state.sessions.set(id, session);
			return Response.json(session);
		}
		match = /^\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
		if (match) {
			const session = state.sessions.get(decodeURIComponent(match[1]));
			if (!session) return error(404, "No such checkout.session", { code: "resource_missing" });
			if (match[2] && method === "POST") {
				if (session.status !== "open") return error(400, "Only open sessions can be expired.");
				session.status = "expired";
			}
			return Response.json(session);
		}
		match = /^\/subscriptions\/([^/]+)$/.exec(path);
		if (match) {
			const subscription = state.subscriptions.get(decodeURIComponent(match[1]));
			if (!subscription) return error(404, "No such subscription", { code: "resource_missing" });
			if (method === "DELETE") {
				if (subscription.status === "canceled") return error(400, "This subscription has already been canceled.");
				Object.assign(subscription, { status: "canceled", ended_at: nowSeconds(), canceled_at: nowSeconds() });
			}
			if (method === "POST" && body.cancel_at_period_end !== undefined) subscription.cancel_at_period_end = body.cancel_at_period_end === "true";
			return Response.json(subscription);
		}
		match = /^\/invoices\/([^/]+)$/.exec(path);
		if (match && method === "GET") {
			const invoice = state.invoices.get(decodeURIComponent(match[1]));
			if (!invoice) return error(404, "No such invoice", { code: "resource_missing" });
			const { paymentIntent, ...rest } = invoice;
			const expanded = Object.values(body.expand ?? {}).includes("payments");
			if (state.legacyInvoices) {
				if (expanded) return error(400, "This property cannot be expanded (payments).");
				return Response.json({ ...rest, payment_intent: paymentIntent });
			}
			return Response.json(expanded
				? { ...rest, payments: { data: [{ payment: { type: "payment_intent", payment_intent: paymentIntent } }] } }
				: rest);
		}
		if (method === "POST" && path === "/refunds") {
			const refund = { id: nextId("re"), object: "refund", payment_intent: body.payment_intent, charge: body.charge, status: "succeeded" };
			state.refunds.push(refund);
			return Response.json(refund);
		}
		if (method === "POST" && path === "/billing_portal/sessions") {
			if (!state.portalConfigured) return error(400, "No configuration provided and your test mode default configuration has not been created.");
			if (!state.customers.has(body.customer)) return error(400, "No such customer", { code: "resource_missing" });
			return Response.json({ id: nextId("bps"), object: "billing_portal.session", url: `https://billing.stripe.com/p/session/${counter}`, return_url: body.return_url, customer: body.customer });
		}
		return error(404, `Unrecognized request URL (${method}: ${path})`);
	}

	return {
		state,
		handle,
		/** Runs `action` with globalThis.fetch pointed at this fake. */
		async run(action) {
			const original = globalThis.fetch;
			globalThis.fetch = handle;
			try {
				return await action();
			} finally {
				globalThis.fetch = original;
			}
		},
		/** The customer completes checkout: a subscription (with a paid first invoice) is created as Stripe would. */
		complete(sessionId, { status = "active", periodEndSeconds = nowSeconds() + 30 * DAY_S, basil = false } = {}) {
			const session = state.sessions.get(sessionId);
			const periodStartSeconds = periodEndSeconds - 30 * DAY_S;
			const subscription = {
				id: nextId("sub"), object: "subscription", customer: session.customer, status,
				cancel_at_period_end: false, cancel_at: null, ended_at: null, metadata: session.subscription_data.metadata ?? {},
				...(basil
					? { items: { data: [{ id: nextId("si"), current_period_start: periodStartSeconds, current_period_end: periodEndSeconds }] } }
					: { current_period_start: periodStartSeconds, current_period_end: periodEndSeconds, items: { data: [{ id: nextId("si") }] } }),
			};
			state.subscriptions.set(subscription.id, subscription);
			invoiceFor(subscription);
			Object.assign(session, { status: "complete", subscription: subscription.id });
			return subscription;
		},
		/** Stripe bills the renewal: the period moves forward (the new invoice is paid or not). */
		renew(subscription, { paid }) {
			const start = subscription.current_period_end;
			Object.assign(subscription, { current_period_start: start, current_period_end: start + 30 * DAY_S, status: paid ? "active" : "past_due" });
			invoiceFor(subscription, paid ? 1000 : 0);
		},
		/** A subscription that was NOT started through our checkout (e.g. made in the dashboard). */
		foreignSubscription(customer = "cus_someoneElse", metadata = {}) {
			const subscription = {
				id: nextId("sub"), object: "subscription", customer, status: "active", cancel_at_period_end: false, cancel_at: null, ended_at: null,
				metadata, current_period_start: nowSeconds(), current_period_end: nowSeconds() + 30 * DAY_S, items: { data: [] },
			};
			state.subscriptions.set(subscription.id, subscription);
			return subscription;
		},
		callsTo(method, pathPrefix) {
			return state.calls.filter((call) => call.method === method && call.path.startsWith(pathPrefix));
		},
	};
}

let eventCounter = 0;

/** A Stripe event envelope. */
export function stripeEvent(type, object) {
	eventCounter += 1;
	return { id: `evt_test${eventCounter.toString().padStart(6, "0")}`, object: "event", type, livemode: false, created: nowSeconds(), data: { object } };
}

/** The Stripe-Signature header for `payload` (string), as Stripe computes it. */
export function signatureHeader(payload, { secret = STRIPE_WEBHOOK_SECRET, timestamp = nowSeconds(), extra = [] } = {}) {
	const signature = createHmac("sha256", secret).update(`${timestamp}.${payload}`).digest("hex");
	return [`t=${timestamp}`, ...extra, `v1=${signature}`].join(",");
}

/** POSTs a signed event to the webhook as Stripe does (JSON, no Origin). Returns { status, data }. */
export async function postWebhook(DB, event, { env = STRIPE_ENV, header, payload = JSON.stringify(event), headers = {} } = {}) {
	const response = await app.request("/api/stripe/webhook", {
		method: "POST",
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"User-Agent": "Stripe/1.0 (+https://stripe.com/docs/webhooks)",
			"Stripe-Signature": header ?? signatureHeader(payload),
			...headers,
		},
		body: payload,
	}, { DB, ...env });
	const text = await response.text();
	return { status: response.status, data: text ? JSON.parse(text) : undefined };
}
