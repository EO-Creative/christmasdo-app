/**
 * "More about this venue" (lib/venue-details.ts). Mounted at /api/venues/details. Anonymous; uncached
 * lookups are capped per network and per day.
 *
 *   GET /?key=<sourceKey | venue:<uuid>>&placeId=<Geoapify place_id>   → VenueDetailsDto
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, requireDb } from "../lib/http.ts";
import { venueDetails } from "../lib/venue-details.ts";
import { isVenueDetailsKey } from "../../shared/venue-details.ts";
import { isGeoapifyPlaceId } from "../../shared/venue-key.ts";

export const venueDetailsRoutes = new Hono<AppEnv>();

venueDetailsRoutes.get("/", async (c) => {
	const key = c.req.query("key");
	const placeId = c.req.query("placeId");
	if (!isVenueDetailsKey(key)) throw apiError(400, "Choose a venue from the search results.");
	if (placeId !== undefined && placeId !== "" && !isGeoapifyPlaceId(placeId)) throw apiError(400, "The map place is invalid.");
	const details = await venueDetails(c, requireDb(c), key.startsWith("venue:") ? key.toLowerCase() : key, placeId || undefined);
	// Ready answers change rarely (profiles and organiser prices are merged live, so keep it short).
	c.header("Cache-Control", details.status === "ready" ? "private, max-age=300" : "no-store");
	return c.json(details);
});
