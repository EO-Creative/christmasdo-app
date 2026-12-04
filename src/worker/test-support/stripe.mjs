/**
 * A fake Stripe API for Worker tests (no network). Install it around a test:
 *
 *   const stripe = fakeStripe();
 *   await stripe.run(async () => { ... app.request(..., { DB, ...STRIPE_ENV }) ... });
 *   const subscription = stripe.complete(sessionId);          // the customer paid on Stripe's page
 *   await postWebhook(DB, stripeEvent("checkout.session.completed", stripe.state.sessions.get(sessionId)));
 *
 * Implements only what lib/billing.ts calls: prices (lookup), customers, checkout sessions (create,
 * retrieve, expire), subscriptions (retrieve, cancel) and billing portal sessions. Every call is
 * recorded in `state.calls`; `state.failWhen = (method, path) => boolean` makes matching calls fail.
 */
import { createHmac } from "node:crypto";
import app from "../index.ts";

export const STRIPE_SECRET_KEY = "sk_test_fakeKey123";
export const STRIPE_WEBHOOK_SECRET = "whsec_testSecret456";
export const STRIPE_ENV = { STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET };

const DAY_S = 24 * 60 * 60;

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
		calls: [],
		failWhen: undefined,
		portalConfigured: true,
	};
	const error = (status, message, extra = {}) => Response.json({ error: { message, type: "invalid_request_error", ...extra } }, { status });

	async function handle(input, init = {}) {
		const url = new URL(String(input));
		if (url.hostname !== "api.stripe.com") throw new Error(`unexpected fetch ${url}`);
		const method = init.method ?? "GET";
		const headers = new Headers(init.headers);
		const params = new URLSearchParams(method === "POST" ? init.body ?? "" : url.search);
		const body = decodeStripeForm(params);
		const path = url.pathname.replace(/^\/v1/, "");
		state.calls.push({ method, path, body, idempotencyKey: headers.get("Idempotency-Key"), authorization: headers.get("Authorization") });
		if (headers.get("Authorization") !== `Bearer ${STRIPE_SECRET_KEY}`) return error(401, "Invalid API Key provided.");
		if (state.failWhen?.(method, path)) return Response.json({ error: { message: "Stripe is down", type: "api_error" } }, { status: 500 });

		if (method === "GET" && path === "/prices") {
			const keys = Object.values(body.lookup_keys ?? {});
			return Response.json({ object: "list", data: state.prices.filter((price) => keys.includes(price.lookup_key) && price.active) });
		}
		if (method === "POST" && path === "/prices") {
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
		let match = /^\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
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
				Object.assign(subscription, { status: "canceled", ended_at: Math.floor(Date.now() / 1000), canceled_at: Math.floor(Date.now() / 1000) });
			}
			return Response.json(subscription);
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
		/** The customer completes checkout: a subscription is created as Stripe would. */
		complete(sessionId, { status = "active", periodEndSeconds = Math.floor(Date.now() / 1000) + 30 * DAY_S, basil = false } = {}) {
			const session = state.sessions.get(sessionId);
			const subscription = {
				id: nextId("sub"), object: "subscription", customer: session.customer, status,
				cancel_at_period_end: false, cancel_at: null, ended_at: null, metadata: session.subscription_data.metadata ?? {},
				...(basil
					? { items: { data: [{ id: nextId("si"), current_period_end: periodEndSeconds }] } }
					: { current_period_end: periodEndSeconds, items: { data: [{ id: nextId("si") }] } }),
			};
			state.subscriptions.set(subscription.id, subscription);
			Object.assign(session, { status: "complete", subscription: subscription.id });
			return subscription;
		},
		/** A subscription that was NOT started through our checkout (e.g. made in the dashboard). */
		foreignSubscription(customer = "cus_someoneElse", metadata = {}) {
			const subscription = {
				id: nextId("sub"), object: "subscription", customer, status: "active", cancel_at_period_end: false, cancel_at: null, ended_at: null,
				metadata, current_period_end: Math.floor(Date.now() / 1000) + 30 * DAY_S, items: { data: [] },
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
	return { id: `evt_test${eventCounter.toString().padStart(6, "0")}`, object: "event", type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object } };
}

/** The Stripe-Signature header for `payload` (string), as Stripe computes it. */
export function signatureHeader(payload, { secret = STRIPE_WEBHOOK_SECRET, timestamp = Math.floor(Date.now() / 1000), extra = [] } = {}) {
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
