/**
 * Minimal Stripe REST client (plain fetch, form encoding; no SDK dependency) and webhook signature
 * verification with WebCrypto. Used only by lib/billing.ts.
 *
 * Configuration: Worker secrets STRIPE_SECRET_KEY (sk_test_… / sk_live_…, or a restricted rk_ key) and
 * STRIPE_WEBHOOK_SECRET (whsec_…). Billing is "configured" only when both are set.
 */
import type { WorkerBindings } from "../types.ts";

const STRIPE_API = "https://api.stripe.com/v1";
const REQUEST_TIMEOUT_MS = 15_000;
/** Stripe's default and recommended webhook timestamp tolerance. */
export const WEBHOOK_TOLERANCE_SECONDS = 300;

export interface StripeConfig {
	secretKey: string;
	webhookSecret: string;
	/** True for live keys (sk_live_/rk_live_); test-mode objects are kept apart by this flag. */
	livemode: boolean;
	/**
	 * Test keys only: whether test-mode subscriptions make listings live. Off unless the var
	 * BILLING_TEST_LISTINGS_LIVE="true" (local development / demos) — otherwise card 4242 would give
	 * free public listings while production runs on test keys.
	 */
	testListingsLive: boolean;
}

/** The Stripe configuration, or null when billing isn't set up (either secret missing). */
export function stripeConfig(env: WorkerBindings): StripeConfig | null {
	const secretKey = env.STRIPE_SECRET_KEY?.trim();
	const webhookSecret = env.STRIPE_WEBHOOK_SECRET?.trim();
	if (!secretKey || !webhookSecret) return null;
	return {
		secretKey,
		webhookSecret,
		livemode: /^(sk|rk)_live_/.test(secretKey),
		testListingsLive: env.BILLING_TEST_LISTINGS_LIVE?.trim() === "true",
	};
}

/** A non-2xx answer from Stripe (or a network failure: status 0). Never carries the key. */
export class StripeError extends Error {
	readonly status: number;
	readonly code: string | undefined;
	readonly type: string | undefined;
	constructor(status: number, message: string, code?: string, type?: string) {
		super(message);
		this.name = "StripeError";
		this.status = status;
		this.code = code;
		this.type = type;
	}
}

export type StripeParams = { [key: string]: string | number | boolean | null | undefined | StripeParams | StripeParams[] | string[] };

/** Stripe's bracketed form encoding: `{ a: { b: 1 }, c: [{ d: 2 }] }` → `a[b]=1&c[0][d]=2`. */
export function encodeStripeForm(params: StripeParams): string {
	const pairs: string[] = [];
	const add = (key: string, value: unknown) => {
		if (value === undefined || value === null) return;
		if (Array.isArray(value)) {
			value.forEach((item, index) => add(`${key}[${index}]`, item));
		} else if (typeof value === "object") {
			for (const [child, childValue] of Object.entries(value as Record<string, unknown>)) add(`${key}[${child}]`, childValue);
		} else {
			pairs.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
		}
	};
	for (const [key, value] of Object.entries(params)) add(key, value);
	return pairs.join("&");
}

/**
 * One Stripe API call. GET/DELETE params go in the query string, POST params in the form body.
 * `idempotencyKey` is sent on create calls so a retried request never makes a second object.
 */
export async function stripeRequest<T>(
	config: StripeConfig,
	method: "GET" | "POST" | "DELETE",
	path: string,
	params: StripeParams = {},
	{ idempotencyKey }: { idempotencyKey?: string } = {},
): Promise<T> {
	const encoded = encodeStripeForm(params);
	const url = `${STRIPE_API}${path}${method !== "POST" && encoded ? `?${encoded}` : ""}`;
	const headers: Record<string, string> = { Authorization: `Bearer ${config.secretKey}` };
	if (method === "POST") headers["Content-Type"] = "application/x-www-form-urlencoded";
	if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
	let response: Response;
	try {
		response = await fetch(url, {
			method,
			headers,
			...(method === "POST" ? { body: encoded } : {}),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (error) {
		throw new StripeError(0, error instanceof Error ? error.name : "network error");
	}
	const data = await response.json().catch(() => undefined) as { error?: { message?: string; code?: string; type?: string } } | undefined;
	if (!response.ok) {
		const error = data?.error;
		throw new StripeError(response.status, error?.message ?? `HTTP ${response.status}`, error?.code, error?.type);
	}
	return data as T;
}

/* ----- Webhook signatures ----- */

const encoder = new TextEncoder();

function toHex(bytes: ArrayBuffer): string {
	return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Compares two strings in time independent of where they differ (lengths are not secret). */
export function constantTimeEqual(first: string, second: string): boolean {
	if (first.length !== second.length) return false;
	let difference = 0;
	for (let index = 0; index < first.length; index += 1) difference |= first.charCodeAt(index) ^ second.charCodeAt(index);
	return difference === 0;
}

/** HMAC-SHA256 of `${timestamp}.${payload}` with the endpoint secret, as lowercase hex (Stripe's v1 scheme). */
export async function stripeSignature(secret: string, timestamp: number | string, payload: Uint8Array): Promise<string> {
	const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	const prefix = encoder.encode(`${timestamp}.`);
	const signed = new Uint8Array(prefix.length + payload.length);
	signed.set(prefix);
	signed.set(payload, prefix.length);
	return toHex(await crypto.subtle.sign("HMAC", key, signed));
}

/**
 * Verifies a `Stripe-Signature` header (`t=…,v1=…[,v1=…][,v0=…]`) over the RAW request body. Any
 * matching v1 signature is accepted (Stripe sends several while a secret is being rolled); the
 * timestamp must be within {@link WEBHOOK_TOLERANCE_SECONDS} of now, in either direction.
 */
export async function verifyStripeSignature(
	header: string | undefined,
	payload: Uint8Array,
	secret: string,
	nowSeconds = Math.floor(Date.now() / 1000),
): Promise<boolean> {
	if (!header || header.length > 2048) return false;
	let timestamp: string | undefined;
	const signatures: string[] = [];
	for (const part of header.split(",")) {
		const index = part.indexOf("=");
		if (index < 0) continue;
		const key = part.slice(0, index).trim();
		const value = part.slice(index + 1).trim();
		if (key === "t") timestamp = value;
		else if (key === "v1" && /^[\da-f]{64}$/i.test(value)) signatures.push(value.toLowerCase());
	}
	if (!timestamp || !/^\d{1,12}$/.test(timestamp) || signatures.length === 0) return false;
	if (Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return false;
	const expected = await stripeSignature(secret, timestamp, payload);
	let matched = false;
	// Check every candidate (no early exit) so timing doesn't reveal which one matched.
	for (const signature of signatures) matched = constantTimeEqual(signature, expected) || matched;
	return matched;
}
