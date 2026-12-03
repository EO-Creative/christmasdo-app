/**
 * Description interpretation (Workers AI with a daily cap). Mounted at /api/interpret.
 * Body: { prompt, location?: { lat, lon, label? } }. With a location, example venues ("somewhere like X") are
 * looked up near it so results can be ranked by similarity and exclude the venue itself.
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { AI_DAILY_LIMIT, inferSearchIntent, type InferenceAi, type InferenceOptions } from "../inference.ts";
import { geoapifyKey } from "../lib/geoapify.ts";
import { findNearbyReferencesCached } from "../lib/reference-venues.ts";
import { hasControlCharacters, isLatitude, isLongitude, isRecord } from "../lib/validation.ts";

export const interpretRoutes = new Hono<AppEnv>();

interpretRoutes.post("/", async (c) => {
	let body: unknown;
	try { body = await c.req.json(); } catch { return c.json({ error: "Description must be valid JSON." }, 400); }
	if (!isRecord(body) || typeof body.prompt !== "string" || body.prompt.length > 500) {
		return c.json({ error: "Describe your preferences in 500 characters or fewer." }, 400);
	}
	const unknownKey = Object.keys(body).find((key) => key !== "prompt" && key !== "location");
	if (unknownKey) return c.json({ error: `Unknown field: ${unknownKey.slice(0, 40)}.` }, 400);
	let location: { lat: number; lon: number; label?: string } | undefined;
	if (body.location !== undefined && body.location !== null) {
		const value = body.location;
		if (!isRecord(value) || Object.keys(value).some((key) => key !== "lat" && key !== "lon" && key !== "label") ||
			!isLatitude(value.lat) || !isLongitude(value.lon)) {
			return c.json({ error: "The selected location has invalid coordinates." }, 400);
		}
		if (value.label !== undefined && (typeof value.label !== "string" || value.label.length > 200 || hasControlCharacters(value.label))) {
			return c.json({ error: "The selected location name is invalid." }, 400);
		}
		location = { lat: value.lat, lon: value.lon, ...(typeof value.label === "string" ? { label: value.label } : {}) };
	}
	const prompt = body.prompt.trim();
	let ai: InferenceAi | undefined;
	if (prompt && c.env.AI && c.env.DB) {
		try {
			const day = new Date().toISOString().slice(0, 10);
			const allowance = await c.env.DB.prepare(`INSERT INTO ai_daily_usage (day, requests) VALUES (?, 1)
				ON CONFLICT(day) DO UPDATE SET requests = requests + 1 WHERE requests < ? RETURNING requests`).bind(day, AI_DAILY_LIMIT).first();
			if (allowance) ai = c.env.AI;
		} catch {
			// If the usage counter is unavailable, do not make an unbounded AI request.
		}
	}
	const apiKey = geoapifyKey(c.env);
	// Lookups are cached and capped per day in D1 (without D1 none are made).
	const options: InferenceOptions = {
		locationLabel: location?.label,
		...(location && apiKey ? {
			resolveNearby: (names: string[]) => findNearbyReferencesCached(c.env.DB, names, { apiKey, latitude: location.lat, longitude: location.lon }),
		} : {}),
	};
	c.header("Cache-Control", "no-store");
	return c.json(await inferSearchIntent(prompt, ai, options));
});
