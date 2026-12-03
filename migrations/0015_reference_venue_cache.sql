-- "Somewhere like X" lookups (src/worker/lib/reference-venues.ts).
-- Results per (normalised name, ~5 km grid cell), including "not found" (result_json = 'null'), kept ~7 days.
CREATE TABLE reference_venue_cache (
	cache_key TEXT PRIMARY KEY NOT NULL CHECK (length(cache_key) <= 200),
	result_json TEXT NOT NULL CHECK (length(CAST(result_json AS BLOB)) <= 2048),
	expires_at INTEGER NOT NULL
);

CREATE INDEX reference_venue_cache_by_expiry ON reference_venue_cache(expires_at, cache_key);

-- Uncached Geoapify name lookups per UTC day, capped with an atomic upsert (like ai_daily_usage).
CREATE TABLE reference_lookup_usage (
	day TEXT PRIMARY KEY NOT NULL,
	lookups INTEGER NOT NULL
);
