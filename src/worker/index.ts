/**
 * Worker entry point. Every API area lives in its own route module under ./routes and is mounted
 * below. To add a feature, create `routes/<feature>.ts` exporting a `Hono<AppEnv>` and add ONE line
 * to `routeModules`. See CLAUDE.md ("How to add a party feature").
 */
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { AppEnv } from "./types.ts";
import { PRODUCTION_ORIGIN } from "../shared/origin.ts";
import { apiError } from "./lib/http.ts";
import { adminRoutes } from "./routes/admin.ts";
import { authRoutes } from "./routes/auth.ts";
import { billingRoutes, stripeWebhookRoutes } from "./routes/billing.ts";
import { businessRoutes } from "./routes/business.ts";
import { guestRoutes } from "./routes/guests.ts";
import { budgetRoutes } from "./routes/budget.ts";
import { dateRoutes } from "./routes/dates.ts";
import { awardRoutes } from "./routes/awards.ts";
import { interpretRoutes } from "./routes/interpret.ts";
import { invitePreviewRoutes } from "./routes/invite-preview.ts";
import { itineraryRoutes } from "./routes/itinerary.ts";
import { locationRoutes } from "./routes/locations.ts";
import { partyRoutes } from "./routes/parties.ts";
import { santaRoutes } from "./routes/santa.ts";
import { searchRoutes } from "./routes/searches.ts";
import { venueRoutes } from "./routes/venues.ts";
import { venueDetailsRoutes } from "./routes/venue-details.ts";
import { venuePriceRoutes } from "./routes/venue-prices.ts";

export type { AppEnv, WorkerBindings } from "./types.ts";

const app = new Hono<AppEnv>();

/**
 * CSRF: state-changing API requests sent by a browser carry an Origin header; it must be this site.
 * (Requests without Origin, such as curl or same-origin GETs, are allowed; bodies are JSON-only and the
 * session cookie is SameSite=Lax.)
 */
/**
 * The ONLY path exempt from the CSRF checks below: Stripe's server-to-server webhook, authenticated by
 * its Stripe-Signature HMAC instead (routes/billing.ts). Exact match on POST; nothing else is exempt.
 */
export const STRIPE_WEBHOOK_PATH = "/api/stripe/webhook";

app.use("/api/*", async (c, next) => {
	const method = c.req.method;
	if (method === "POST" && c.req.path === STRIPE_WEBHOOK_PATH) return next();
	if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
		const origin = c.req.header("Origin");
		if (origin !== undefined && origin !== new URL(c.req.url).origin && origin !== PRODUCTION_ORIGIN) {
			throw apiError(403, "This request came from another website, so it was blocked.");
		}
		// Defence in depth: browsers label cross-site requests even when Origin is stripped.
		const fetchSite = c.req.header("Sec-Fetch-Site");
		if (fetchSite !== undefined && fetchSite !== "same-origin" && fetchSite !== "none") {
			throw apiError(403, "This request came from another website, so it was blocked.");
		}
		// JSON-only bodies: a form or text/plain post (which needs no CORS preflight) is refused.
		const hasBody = c.req.raw.body !== null && c.req.header("Content-Length") !== "0";
		const type = c.req.header("Content-Type");
		if (hasBody && !/^application\/json\b/i.test(type ?? "")) {
			throw apiError(415, "Send the request body as JSON.");
		}
	}
	await next();
});

/** [mount path, routes]. Party features mount at `/api/parties/:partyId/<feature>`. */
const routeModules: ReadonlyArray<readonly [string, Hono<AppEnv>]> = [
	["/api", locationRoutes], // /api/suggest, /api/geocode
	["/api/interpret", interpretRoutes],
	["/api/venues/details", venueDetailsRoutes], // "More about this venue" (free sources, cached)
	["/api/venues", venueRoutes],
	["/api/searches", searchRoutes],
	["/api/auth", authRoutes], // magic-link sign-in, sessions, account
	["/api/parties", partyRoutes],
	["/api/business", businessRoutes], // venue business accounts: claims, new venues, profiles
	["/api/admin", adminRoutes], // site admins (user_roles): venue review queue, comps, admin roles
	["/api/billing", billingRoutes], // venue listing billing (Stripe Checkout / portal)
	["/api/stripe", stripeWebhookRoutes], // Stripe webhook (signature-verified; CSRF-exempt, see above)
	["/p", invitePreviewRoutes], // link-preview meta for invite pages (assets.run_worker_first)
	["/api/parties/:partyId/guests", guestRoutes],
	["/api/parties/:partyId/budget", budgetRoutes],
	["/api/parties/:partyId/itinerary", itineraryRoutes], // includes /calendar.ics
	["/api/parties/:partyId/santa", santaRoutes],
	["/api/parties/:partyId/dates", dateRoutes],
	["/api/parties/:partyId/awards", awardRoutes],
	["/api/parties/:partyId/venue-prices", venuePriceRoutes], // organiser price-per-head reports
];

for (const [path, routes] of routeModules) app.route(path, routes);

app.notFound((c) => c.json({ error: "Not found." }, 404));
app.onError((error, c) => {
	if (error instanceof HTTPException) return error.getResponse();
	console.error(error);
	return c.json({ error: "Something went wrong. Please try again." }, 500);
});

export default app;
