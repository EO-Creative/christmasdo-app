import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AppEnv } from "../types.ts";

/** Every API error uses this body shape. */
export interface ApiErrorBody {
	error: string;
}

/**
 * Creates an exception that Hono turns into a `{ error }` JSON response with the given status.
 * `throw apiError(404, "…")` from any handler or helper; no extra error middleware is required.
 */
export function apiError(status: ContentfulStatusCode, message: string): HTTPException {
	const body: ApiErrorBody = { error: message };
	return new HTTPException(status, {
		message,
		res: new Response(JSON.stringify(body), {
			status,
			headers: { "Content-Type": "application/json; charset=UTF-8", "Cache-Control": "no-store" },
		}),
	});
}

/** Returns the D1 binding or throws a 503 `{ error }` when the database is not configured. */
export function requireDb(c: Context<AppEnv>): D1Database {
	if (!c.env.DB) throw apiError(503, "Party planning is not configured. Set up the Cloudflare D1 database.");
	return c.env.DB;
}

/** Marks a response as personalised / live data that must not be cached. Call on every read. */
export function noStore(c: Context<AppEnv>): void {
	c.header("Cache-Control", "no-store");
}

interface JsonBodyOptions {
	/** Reject bodies larger than this many bytes (default 16 KB). */
	maxBytes?: number;
	/** Message for malformed JSON (default "Request body must be valid JSON."). */
	invalidMessage?: string;
}

/**
 * Reads a JSON object body defensively: enforces a size cap (by header and by actual length) and
 * requires a plain object. Throws 400/413 `{ error }` responses.
 */
export async function readJsonObject(c: Context<AppEnv>, options: JsonBodyOptions = {}): Promise<Record<string, unknown>> {
	const maxBytes = options.maxBytes ?? 16_384;
	const invalidMessage = options.invalidMessage ?? "Request body must be valid JSON.";
	if (Number(c.req.header("content-length") || 0) > maxBytes) throw apiError(413, "Request body is too large.");
	let text: string;
	try {
		text = await c.req.text();
	} catch {
		throw apiError(400, invalidMessage);
	}
	if (new TextEncoder().encode(text).length > maxBytes) throw apiError(413, "Request body is too large.");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		throw apiError(400, invalidMessage);
	}
	if (body === null || typeof body !== "object" || Array.isArray(body)) throw apiError(400, invalidMessage);
	return body as Record<string, unknown>;
}

/** Throws a 400 when the body contains keys outside `allowed` (catches client typos early). */
export function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
	const unknown = Object.keys(body).find((key) => !allowed.includes(key));
	if (unknown) throw apiError(400, `Unknown field: ${unknown.slice(0, 40)}.`);
}
