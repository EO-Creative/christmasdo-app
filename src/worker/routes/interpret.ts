/** Description interpretation (Workers AI with a daily cap). Mounted at /api/interpret. */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { inferSearchIntent, type InferenceAi } from "../inference.ts";
import { isRecord } from "../lib/validation.ts";

export const interpretRoutes = new Hono<AppEnv>();

interpretRoutes.post("/", async (c) => {
	let body: unknown;
	try { body = await c.req.json(); } catch { return c.json({ error: "Description must be valid JSON." }, 400); }
	if (!isRecord(body) || typeof body.prompt !== "string" || body.prompt.length > 500) {
		return c.json({ error: "Describe your preferences in 500 characters or fewer." }, 400);
	}
	const prompt = body.prompt.trim();
	let ai: InferenceAi | undefined;
	if (prompt && c.env.AI && c.env.DB) {
		try {
			const day = new Date().toISOString().slice(0, 10);
			const allowance = await c.env.DB.prepare(`INSERT INTO ai_daily_usage (day, requests) VALUES (?, 1)
				ON CONFLICT(day) DO UPDATE SET requests = requests + 1 WHERE requests < 100 RETURNING requests`).bind(day).first();
			if (allowance) ai = c.env.AI;
		} catch {
			// If the usage counter is unavailable, do not make an unbounded AI request.
		}
	}
	return c.json(await inferSearchIntent(prompt, ai));
});
