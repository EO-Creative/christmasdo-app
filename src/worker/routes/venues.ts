/** Nearby venue search (Geoapify Places, cached in D1). Mounted at /api/venues. */
import { Hono } from "hono";
import { isSearchIntent, parseSearchIntent, type VenueType } from "../../shared/search-intent.ts";
import type { AppEnv } from "../types.ts";
import { getCachedVenueResults } from "../venue-cache.ts";
import {
	categoriesByType, geoapifyKey, hasSocialGamesEvidence, isUnsuitableVenue, requestedCategories,
	sortVenueCandidates, venueResult, venueTypes, type NormalizedVenue,
} from "../lib/geoapify.ts";
import { isRecord } from "../lib/validation.ts";
import { isRadiusKm, radiusOptionsSentence } from "../../shared/venue-search.ts";
import { withVenueProfiles } from "../lib/venues.ts";
import { isReferencePlace, isReferenceResult, rankCandidates, similarityScore } from "../lib/venue-ranking.ts";

export const venueRoutes = new Hono<AppEnv>();

venueRoutes.get("/", async (c) => {
	const lat = c.req.query("lat");
	const lon = c.req.query("lon");
	const typeParam = c.req.query("types");
	const groupSizeParam = c.req.query("groupSize");
	const radiusParam = c.req.query("radiusKm");
	const prompt = c.req.query("prompt")?.trim() ?? "";
	if (prompt.length > 500) return c.json({ error: "Describe your preferences in 500 characters or fewer." }, 400);

	if (lat === undefined || lon === undefined) {
		return c.json({ error: "A location is required before searching for venues." }, 400);
	}
	if (lat.trim() === "" || lon.trim() === "") {
		return c.json({ error: "The selected location has invalid coordinates." }, 400);
	}
	const latitude = Number(lat);
	const longitude = Number(lon);
	if (
		!Number.isFinite(latitude) ||
		latitude < -90 ||
		latitude > 90 ||
		!Number.isFinite(longitude) ||
		longitude < -180 ||
		longitude > 180
	) {
		return c.json({ error: "The selected location has invalid coordinates." }, 400);
	}
	if (!typeParam) return c.json({ error: "Select at least one venue type." }, 400);

	const types = typeParam.split(",").map((type) => type.trim()).filter(Boolean);
	if (types.length === 0 || types.some((type) => !venueTypes.includes(type as VenueType))) {
		return c.json({ error: "One or more selected venue types are not supported." }, 400);
	}
	if (new Set(types).size !== types.length) return c.json({ error: "Each venue type can only be selected once." }, 400);
	const groupSize = Number(groupSizeParam);
	if (
		groupSizeParam === undefined ||
		groupSizeParam.trim() === "" ||
		!Number.isSafeInteger(groupSize) ||
		groupSize < 1 || groupSize > 10000
	) {
		return c.json({ error: "Enter a valid whole-number group size between 1 and 10,000." }, 400);
	}
	const radiusKm = Number(radiusParam);
	if (radiusParam === undefined || radiusParam.trim() === "" || !isRadiusKm(radiusKm)) {
		return c.json({ error: `Choose a search radius of ${radiusOptionsSentence}.` }, 400);
	}

	const apiKey = geoapifyKey(c.env);
	if (!apiKey) {
		return c.json({ error: "Venue search is not configured. Add GEOAPIFY_API_KEY to the Worker settings." }, 503);
	}

	let intent = parseSearchIntent(prompt);
	const intentParam = c.req.query("intent");
	if (intentParam !== undefined) {
		try {
			const parsed: unknown = JSON.parse(intentParam);
			if (!isSearchIntent(parsed)) return c.json({ error: "Search filters are invalid." }, 400);
			intent = parsed;
		} catch {
			return c.json({ error: "Search filters are invalid." }, 400);
		}
	}
	const selectedCategories = types.flatMap((type) => requestedCategories(type as VenueType, intent));
	try {
		const results = await getCachedVenueResults(c.env.DB, {
			latitude, longitude, radiusKm, groupSize, types: types as VenueType[], filters: intent,
		}, async () => {
		const fetchPlaces = async (categories: string[]): Promise<unknown[]> => {
			const params = new URLSearchParams({
				apiKey,
				categories: categories.join(","),
				filter: `circle:${longitude},${latitude},${Math.round(radiusKm * 1000)}`,
				bias: `proximity:${longitude},${latitude}`,
				limit: "100",
				lang: "en",
			});
			const response = await fetch(`https://api.geoapify.com/v2/places?${params}`, {
				signal: AbortSignal.timeout(10000),
			});
			if (!response.ok) throw new Error("Venue provider unavailable");
			const data: unknown = await response.json();
			if (!isRecord(data) || !Array.isArray(data.features)) throw new Error("Venue search returned an invalid response.");
			return data.features;
		};

		const categoryResults = await Promise.all(types.map(async (type) => {
			const categories = requestedCategories(type as VenueType, intent);
			const features = categories.length ? await fetchPlaces(categories) : [];
			const elements = rankCandidates(features
				.map((feature) => {
					const properties = isRecord(feature) ? feature.properties : undefined;
					if (isReferencePlace(properties, intent)) return undefined;
					const venue = venueResult(properties, categories, latitude, longitude);
					return venue && !isUnsuitableVenue(properties, selectedCategories, groupSize, venue.tags.capacity)
						? { venue, score: similarityScore(properties, intent) } : undefined;
				})
				.filter((candidate): candidate is { venue: NormalizedVenue; score: number } => candidate !== undefined), sortVenueCandidates)
				.slice(0, 20);
			const scores = new Map(features.map((feature) => {
				const properties = isRecord(feature) ? feature.properties : undefined;
				return [isRecord(properties) && typeof properties.place_id === "string" ? properties.place_id : "", similarityScore(properties, intent)] as const;
			}));
			return [type, elements, features, scores] as const;
		}));
		const results = Object.fromEntries(categoryResults.map(([type, elements]) => [type, elements])) as Record<VenueType, NormalizedVenue[]>;
		for (const type of venueTypes) results[type] ??= [];
		if (intent.socialGames && types.includes("activities")) {
			// Game bars come from every bar category: reuse the Drinks fetch only when it was not narrowed.
			const drinksNarrowed = Boolean(intent.drinkCategories?.length);
			const drinksFeatures = drinksNarrowed ? undefined : categoryResults.find(([type]) => type === "drinks")?.[2];
			const barFeatures = drinksFeatures ?? await fetchPlaces(categoriesByType.drinks);
			const activityScores = categoryResults.find(([type]) => type === "activities")?.[3];
			const gameBars = barFeatures
				.map((feature) => {
					const properties = isRecord(feature) ? feature.properties : undefined;
					if (!hasSocialGamesEvidence(properties) || isReferencePlace(properties, intent)) return undefined;
					const venue = venueResult(properties, categoriesByType.drinks, latitude, longitude);
					return venue && !isUnsuitableVenue(properties, selectedCategories, groupSize, venue.tags.capacity)
						? { venue, score: similarityScore(properties, intent) } : undefined;
				})
				.filter((candidate): candidate is { venue: NormalizedVenue; score: number } => candidate !== undefined);
			const merged = new Map<string, { venue: NormalizedVenue; score: number }>();
			for (const venue of results.activities) merged.set(venue.id, { venue, score: activityScores?.get(venue.id) ?? 0 });
			for (const candidate of gameBars) {
				const existing = merged.get(candidate.venue.id);
				merged.set(candidate.venue.id, existing ? { ...existing, score: Math.max(existing.score, candidate.score) } : candidate);
			}
			results.activities = rankCandidates([...merged.values()], sortVenueCandidates).slice(0, 20);
		}
		return results;
		});
		// Business profiles merge after the cache, so edits and listing changes show immediately.
		const withProfiles = await withVenueProfiles(c.env.DB, results, { latitude, longitude, radiusKm, groupSize, types: types as VenueType[], intent });
		// Example venues ("like X") stay out, including a business profile injected for the same place.
		if (intent.referenceVenues?.length) {
			for (const type of venueTypes) withProfiles[type] = (withProfiles[type] ?? []).filter((venue) => !isReferenceResult(venue, intent));
		}
		return c.json({ results: withProfiles });
	} catch (error) {
		if (error instanceof Error && error.message === "Venue search returned an invalid response.") {
			return c.json({ error: error.message }, 502);
		}
		return c.json({ error: "Venue search is temporarily unavailable. Please try again shortly." }, 502);
	}
});
