-- Date poll: Doodle-style availability for choosing the party date.
-- Candidate dates (date_options), each member's yes/maybe/no per date (date_responses), and one poll
-- state row per party (date_polls; created on first write, absent means "open, no deadline").

CREATE TABLE date_options (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	-- Local calendar date, no time zone.
	date TEXT NOT NULL CHECK (date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	start_time TEXT CHECK (start_time IS NULL OR start_time GLOB '[0-2][0-9]:[0-5][0-9]'),
	label TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 60),
	created_at INTEGER NOT NULL
);

-- unique(party_id, date, start_time), treating "no start time" as one value (plain UNIQUE allows many NULLs).
CREATE UNIQUE INDEX date_options_unique_slot ON date_options(party_id, date, coalesce(start_time, ''));

CREATE TABLE date_responses (
	option_id TEXT NOT NULL REFERENCES date_options(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	answer TEXT NOT NULL CHECK (answer IN ('yes', 'maybe', 'no')),
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (option_id, member_id)
);

CREATE INDEX date_responses_by_member ON date_responses(member_id);

CREATE TABLE date_polls (
	party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
	-- Epoch milliseconds after which answers are no longer accepted; NULL for no deadline.
	deadline INTEGER CHECK (deadline IS NULL OR deadline > 0),
	chosen_option_id TEXT REFERENCES date_options(id) ON DELETE SET NULL,
	updated_at INTEGER NOT NULL
);
