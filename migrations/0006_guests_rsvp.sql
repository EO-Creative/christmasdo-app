-- Guests & RSVP: every party member (including guests the organiser adds by name, whose browser_id is
-- NULL until someone claims the row) carries an RSVP, dietary needs and a plus-one count.
-- Additive only: existing members default to a pending RSVP with no dietary needs.

-- 'pending' until the guest answers.
ALTER TABLE party_members ADD COLUMN rsvp TEXT NOT NULL DEFAULT 'pending'
	CHECK (rsvp IN ('pending', 'yes', 'maybe', 'no'));
-- Comma-separated tags from a fixed list (see src/shared/guests.ts), e.g. 'vegan,nut_allergy'.
ALTER TABLE party_members ADD COLUMN dietary TEXT
	CHECK (dietary IS NULL OR (length(dietary) BETWEEN 1 AND 200 AND dietary NOT GLOB '*[^a-z_,]*'));
-- Private to the organiser and the guest themselves.
ALTER TABLE party_members ADD COLUMN dietary_notes TEXT
	CHECK (dietary_notes IS NULL OR length(dietary_notes) BETWEEN 1 AND 200);
ALTER TABLE party_members ADD COLUMN accessibility_notes TEXT
	CHECK (accessibility_notes IS NULL OR length(accessibility_notes) BETWEEN 1 AND 200);
ALTER TABLE party_members ADD COLUMN plus_ones INTEGER NOT NULL DEFAULT 0
	CHECK (plus_ones BETWEEN 0 AND 3);
ALTER TABLE party_members ADD COLUMN rsvp_updated_at INTEGER;
-- 1 for rows the organiser added by name (POST /guests). Leaving such a row unlinks the device
-- instead of deleting the organiser's entry.
ALTER TABLE party_members ADD COLUMN added_by_organiser INTEGER NOT NULL DEFAULT 0
	CHECK (added_by_organiser IN (0, 1));
-- 1 when the organiser wrote the current note. Organiser-written notes are never shown to the member
-- (whoever claims an organiser-added row must not read what the organiser recorded about that person).
ALTER TABLE party_members ADD COLUMN dietary_notes_by_organiser INTEGER NOT NULL DEFAULT 0
	CHECK (dietary_notes_by_organiser IN (0, 1));
ALTER TABLE party_members ADD COLUMN accessibility_notes_by_organiser INTEGER NOT NULL DEFAULT 0
	CHECK (accessibility_notes_by_organiser IN (0, 1));
