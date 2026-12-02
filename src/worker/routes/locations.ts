/** Location autocomplete and geocoding. Mounted at /api (serves /api/suggest and /api/geocode). */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { geoapifyKey, locationResult, primaryLocationName } from "../lib/geoapify.ts";
import { isRecord } from "../lib/validation.ts";

export const locationRoutes = new Hono<AppEnv>();

locationRoutes.get("/suggest", async (c) => {
	const text = c.req.query("q")?.trim() ?? "";
	if (!text) return c.json({ error: "Enter a location to search." }, 400);
	if (text.length > 200) return c.json({ error: "Location text is too long." }, 400);
	if (text.length < 3) return c.json({ results: [] });

	const apiKey = geoapifyKey(c.env);
	if (!apiKey) {
		return c.json({ error: "Location search is not configured. Add GEOAPIFY_API_KEY to the Worker settings." }, 503);
	}

	try {
		const params = new URLSearchParams({ apiKey, text, format: "json", limit: "5", type: "city" });
		const response = await fetch(`https://api.geoapify.com/v1/geocode/autocomplete?${params}`, {
			signal: AbortSignal.timeout(10000),
		});
		if (!response.ok) return c.json({ error: "Location suggestions are temporarily unavailable." }, 502);
		const data: unknown = await response.json();
		if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) {
			return c.json({ error: "Location search returned an invalid response." }, 502);
		}
		const prefix = text.split(",")[0].trim().toLocaleLowerCase();
		const ordered = [...(data as { results: unknown[] }).results].sort((a, b) =>
			Number(primaryLocationName(b).startsWith(prefix)) - Number(primaryLocationName(a).startsWith(prefix)));
		const results = ordered.map(locationResult).filter(Boolean);
		return c.json({ results });
	} catch {
		return c.json({ error: "Location suggestions are temporarily unavailable." }, 502);
	}
});

locationRoutes.get("/geocode", async (c) => {
	const text = c.req.query("q")?.trim();
	if (!text) return c.json({ error: "Enter a location to search." }, 400);
	if (text.length > 200) return c.json({ error: "Location text is too long." }, 400);

	const apiKey = geoapifyKey(c.env);
	if (!apiKey) {
		return c.json({ error: "Location search is not configured. Add GEOAPIFY_API_KEY to the Worker settings." }, 503);
	}

	try {
		const lookup = async (cityOnly: boolean): Promise<unknown[]> => {
			const params = new URLSearchParams({ apiKey, text, format: "json", limit: cityOnly ? "5" : "1" });
			if (cityOnly) params.set("type", "city");
			const response = await fetch(`https://api.geoapify.com/v1/geocode/search?${params}`, { signal: AbortSignal.timeout(10000) });
			if (!response.ok) throw new Error("unavailable");
			const data: unknown = await response.json();
			if (!isRecord(data) || !Array.isArray(data.results)) throw new Error("invalid");
			return data.results;
		};
		const cityResults = await lookup(true);
		const locality = text.split(",")[0].trim().toLocaleLowerCase();
		const exactCity = cityResults.find((result) => primaryLocationName(result) === locality && locationResult(result));
		const candidates = exactCity ? [exactCity] : await lookup(false);
		const results = candidates.map(locationResult).filter(Boolean);
		return c.json({ results });
	} catch (error) {
		return c.json({ error: error instanceof Error && error.message === "invalid" ? "Location search returned an invalid response." : "Location search is temporarily unavailable. Please try again." }, 502);
	}
});
