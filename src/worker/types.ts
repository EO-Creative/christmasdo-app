import type { InferenceAi } from "./inference.ts";
import type { SessionUser } from "./lib/auth.ts";

/** Bindings configured in wrangler.json (plus secrets from .dev.vars / `wrangler secret`). */
export type WorkerBindings = {
	GEOAPIFY_API_KEY?: string;
	DB?: D1Database;
	AI?: InferenceAi;
	ASSETS?: Fetcher;
	/** Cloudflare Email Service (`send_email` binding); see lib/mailer.ts. */
	EMAIL?: SendEmail;
};

/**
 * Per-request values. `session` caches the signed-in user lookup (lib/auth.ts getSessionUser);
 * `siteAdmin` caches the site-admin role check (lib/site-roles.ts isSiteAdmin).
 */
export type AppVariables = { session?: Promise<SessionUser | null>; siteAdmin?: Promise<boolean> };

/** Hono environment shared by every route module: `new Hono<AppEnv>()`. */
export type AppEnv = { Bindings: WorkerBindings; Variables: AppVariables };
