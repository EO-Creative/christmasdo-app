import type { InferenceAi } from "./inference.ts";

/** Bindings configured in wrangler.json (plus secrets from .dev.vars / `wrangler secret`). */
export type WorkerBindings = { GEOAPIFY_API_KEY?: string; DB?: D1Database; AI?: InferenceAi; ASSETS?: Fetcher };

/** Hono environment shared by every route module: `new Hono<AppEnv>()`. */
export type AppEnv = { Bindings: WorkerBindings };
