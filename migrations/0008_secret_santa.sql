-- Secret Santa: opt-in gift exchange within a party.
-- Privacy: santa_assignments is never returned in full by the API. A member only ever sees their
-- own receiver; the organiser only sees who has opened their match (revealed_at), not the pairs.

-- One row per party, created lazily on the first settings change or draw.
CREATE TABLE santa_settings (
	party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	spend_limit_pence INTEGER CHECK (spend_limit_pence IS NULL OR spend_limit_pence BETWEEN 0 AND 100000),
	exchange_date TEXT CHECK (exchange_date IS NULL OR exchange_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
	notes TEXT CHECK (notes IS NULL OR length(notes) <= 500),
	status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'drawn')),
	drawn_at INTEGER,
	-- Random id of the current draw; the draw batch only writes assignments for its own token.
	draw_token TEXT,
	-- Transparency: everyone sees how many times names were drawn (redraw-shopping is visible).
	draw_count INTEGER NOT NULL DEFAULT 0 CHECK (draw_count >= 0),
	last_drawn_at INTEGER,
	updated_at INTEGER NOT NULL,
	CHECK ((status = 'drawn') = (drawn_at IS NOT NULL)),
	CHECK ((status = 'drawn') = (draw_token IS NOT NULL))
);

CREATE TABLE santa_participants (
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	wishlist TEXT CHECK (wishlist IS NULL OR length(wishlist) <= 1000),
	joined_at INTEGER NOT NULL,
	PRIMARY KEY (party_id, member_id)
);

-- Symmetric "don't pair these two" (e.g. couples). Stored once with member_a < member_b.
CREATE TABLE santa_exclusions (
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	member_a TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	member_b TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (party_id, member_a, member_b),
	CHECK (member_a < member_b)
);

CREATE TABLE santa_assignments (
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	-- NO ACTION (not CASCADE): a member who is part of a draw can't be deleted, otherwise the
	-- missing row would reveal who their Santa was. Deleting the whole party still cascades, because
	-- NO ACTION is checked at the end of the statement, after party_id's cascade removed these rows.
	giver_member_id TEXT NOT NULL REFERENCES party_members(id),
	receiver_member_id TEXT NOT NULL REFERENCES party_members(id),
	revealed_at INTEGER,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (party_id, giver_member_id),
	UNIQUE (party_id, receiver_member_id),
	CHECK (giver_member_id <> receiver_member_id)
);
