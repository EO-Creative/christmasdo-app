-- Run of the night: the party's timed itinerary. Times are local wall-clock HH:MM; an end time earlier
-- than the start (23:00 → 01:30) means the next day. Items are ordered by `position` (organiser-controlled).

CREATE TABLE itinerary_items (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	position INTEGER NOT NULL CHECK (position >= 0),
	start_time TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
	end_time TEXT CHECK (end_time IS NULL OR end_time GLOB '[0-2][0-9]:[0-5][0-9]'),
	title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
	notes TEXT CHECK (notes IS NULL OR length(notes) <= 300),
	venue_name TEXT CHECK (venue_name IS NULL OR length(venue_name) BETWEEN 1 AND 200),
	venue_address TEXT CHECK (venue_address IS NULL OR length(venue_address) <= 300),
	lat REAL CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
	lon REAL CHECK (lon IS NULL OR lon BETWEEN -180 AND 180),
	venue_id TEXT CHECK (venue_id IS NULL OR length(venue_id) BETWEEN 1 AND 200),
	kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('meet', 'activity', 'food', 'drinks', 'travel', 'other')),
	created_at INTEGER NOT NULL,
	CHECK ((lat IS NULL) = (lon IS NULL))
);

CREATE INDEX itinerary_items_by_party ON itinerary_items(party_id, position);
