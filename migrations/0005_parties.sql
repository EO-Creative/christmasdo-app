-- Parties are the central object of Christmas Do. A party owns members, and (optionally) an active
-- shared venue search whose shortlist and votes everyone in the party sees.

CREATE TABLE parties (
	id TEXT PRIMARY KEY NOT NULL,
	name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
	event_date TEXT CHECK (event_date IS NULL OR event_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	start_time TEXT CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
	area_label TEXT CHECK (area_label IS NULL OR length(area_label) <= 200),
	area_lat REAL CHECK (area_lat IS NULL OR area_lat BETWEEN -90 AND 90),
	area_lon REAL CHECK (area_lon IS NULL OR area_lon BETWEEN -180 AND 180),
	budget_per_head_pence INTEGER CHECK (budget_per_head_pence IS NULL OR budget_per_head_pence >= 0),
	currency TEXT NOT NULL DEFAULT 'GBP' CHECK (length(currency) = 3),
	notes TEXT CHECK (notes IS NULL OR length(notes) <= 1000),
	-- SHA-256 hex of the organiser's admin token; the token itself is never stored.
	admin_token_hash TEXT NOT NULL,
	active_search_id TEXT REFERENCES searches(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

-- Keep this table minimal: feature migrations (e.g. 0006 Guests & RSVP) ALTER it to add columns.
CREATE TABLE party_members (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	-- The browser's random id (X-Browser-Id). NULL for guests added by the organiser without the app.
	browser_id TEXT,
	name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
	created_at INTEGER NOT NULL,
	UNIQUE (party_id, browser_id)
);

CREATE INDEX party_members_by_party ON party_members(party_id, created_at);

ALTER TABLE searches ADD COLUMN party_id TEXT REFERENCES parties(id) ON DELETE SET NULL;

CREATE INDEX searches_by_party ON searches(party_id);
