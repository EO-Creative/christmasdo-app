-- Office awards: tongue-in-cheek categories voted on by the team and revealed on the night.
-- One awards phase per party (no row = 'setup'). Phases move setup <-> voting -> revealed, and revealed
-- is final. Votes are secret: the API only ever returns the caller's own vote, voter counts and, once
-- revealed, the winners frozen into award_results at the moment of the reveal.

CREATE TABLE awards_state (
	party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	phase TEXT NOT NULL DEFAULT 'setup' CHECK (phase IN ('setup', 'voting', 'revealed')),
	updated_at INTEGER NOT NULL
);

CREATE TABLE award_categories (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
	description TEXT CHECK (description IS NULL OR length(description) BETWEEN 1 AND 140),
	emoji TEXT NOT NULL CHECK (length(emoji) BETWEEN 1 AND 16),
	position INTEGER NOT NULL CHECK (position >= 0),
	created_by_member_id TEXT REFERENCES party_members(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL
);

CREATE INDEX award_categories_by_party ON award_categories(party_id, position);
CREATE UNIQUE INDEX award_categories_unique_title ON award_categories(party_id, lower(title));

-- One vote per member per category. Leaving the party removes the person's votes and votes for them
-- (results already revealed are unaffected: they live in award_results).
CREATE TABLE award_votes (
	category_id TEXT NOT NULL REFERENCES award_categories(id) ON DELETE CASCADE,
	voter_member_id TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	nominee_member_id TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	PRIMARY KEY (category_id, voter_member_id),
	CHECK (voter_member_id <> nominee_member_id)
);

CREATE INDEX award_votes_by_voter ON award_votes(voter_member_id);
CREATE INDEX award_votes_by_nominee ON award_votes(nominee_member_id);

-- Results frozen at the reveal so later membership changes cannot alter them (or hint at how anyone
-- voted). winners is a JSON array of { memberId, name, votes } (several entries on a tie).
CREATE TABLE award_results (
	category_id TEXT PRIMARY KEY NOT NULL REFERENCES award_categories(id) ON DELETE CASCADE,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	winners TEXT NOT NULL CHECK (json_valid(winners) AND json_type(winners) = 'array'),
	total_votes INTEGER NOT NULL CHECK (total_votes >= 0),
	created_at INTEGER NOT NULL
);

CREATE INDEX award_results_by_party ON award_results(party_id);
