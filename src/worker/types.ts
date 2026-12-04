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
	/** Stripe secret key (sk_test_… / sk_live_…); billing is off unless this AND the webhook secret are set. */
	STRIPE_SECRET_KEY?: string;
	/** Signing secret (whsec_…) of the https://christmasdo.app/api/stripe/webhook endpoint. */
	STRIPE_WEBHOOK_SECRET?: string;
	/** "true": test-mode subscriptions make listings live (local dev/demos only; never in production). */
	BILLING_TEST_LISTINGS_LIVE?: string;
};

/**
 * Per-request values. `session` caches the signed-in user lookup (lib/auth.ts getSessionUser);
 * `siteAdmin` caches the site-admin role check (lib/site-roles.ts isSiteAdmin).
 */
export type AppVariables = { session?: Promise<SessionUser | null>; siteAdmin?: Promise<boolean> };

/** Hono environment shared by every route module: `new Hono<AppEnv>()`. */
export type AppEnv = { Bindings: WorkerBindings; Variables: AppVariables };
