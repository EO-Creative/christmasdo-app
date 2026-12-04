-- "More about this venue" (src/worker/lib/venue-details.ts): enrichment from free sources, cached per venue.
-- venue_key is a map sourceKey (src/shared/venue-key.ts) or 'venue:<uuid>' for a profile-only venue.
-- status: 'ok' (payload served until expires_at, ~30 days), 'failed' (nothing found / provider error;
-- retried after expires_at), 'pending' (one request is enriching now; the row is a lock until expires_at).
-- Live business profiles and organiser price reports are merged in on every read, never cached here.
CREATE TABLE venue_details_cache (
	venue_key TEXT PRIMARY KEY NOT NULL CHECK (length(venue_key) BETWEEN 1 AND 220),
	status TEXT NOT NULL CHECK (status IN ('ok', 'failed', 'pending')),
	payload_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(payload_json) AND length(CAST(payload_json AS BLOB)) <= 8192),
	fetched_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL
);

CREATE INDEX venue_details_cache_by_expiry ON venue_details_cache(expires_at, venue_key);

-- Uncached enrichments ('enrich') and AI summaries ('ai') per UTC day, capped with an atomic upsert.
CREATE TABLE venue_details_usage (
	day TEXT NOT NULL CHECK (length(day) = 10),
	kind TEXT NOT NULL CHECK (kind IN ('enrich', 'ai')),
	count INTEGER NOT NULL,
	PRIMARY KEY (day, kind)
);

-- "What we paid per head", reported by a party's organiser for a venue the party searched for.
-- One report per party per venue; reports vanish with the party. Never exposed with the party or reporter.
CREATE TABLE venue_price_reports (
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	venue_key TEXT NOT NULL CHECK (length(venue_key) BETWEEN 1 AND 220),
	-- The reporting organiser's account, so one organiser's many parties count once (NULL: legacy party).
	reporter_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	price_per_head_pence INTEGER NOT NULL CHECK (price_per_head_pence BETWEEN 100 AND 100000),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (party_id, venue_key)
);

CREATE INDEX venue_price_reports_by_venue ON venue_price_reports(venue_key, updated_at);
