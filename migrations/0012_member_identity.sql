-- Member identity hardening.
--
-- 1. claimable: an organiser-added row (browser_id NULL) is offered in "I'm <name>" only while
--    claimable = 1. Claiming sets it to 0 and a self-leave keeps it 0, so the next person to open the
--    invite link can't pick up someone else's RSVP, private notes, Secret Santa match or budget. Only
--    the organiser re-opens a row (POST /guests/:id/unlink with { reopen: true }).
-- 2. member_devices: extra browsers linked to an existing member (e.g. the organiser's laptop and
--    phone), so one person never shows up twice. party_members.browser_id stays the first device.
-- 3. Party venue votes are counted per member, not per browser (see src/worker/routes/searches.ts).

ALTER TABLE party_members ADD COLUMN claimable INTEGER NOT NULL DEFAULT 1 CHECK (claimable IN (0, 1));

-- Rows linked to a device have been claimed (or joined directly).
UPDATE party_members SET claimable = 0 WHERE browser_id IS NOT NULL;

-- Device-less rows that show signs of a past claim (member-written notes, Secret Santa, date poll
-- answers or award votes are only possible from a linked device) stay closed until the organiser
-- re-opens them.
UPDATE party_members SET claimable = 0
WHERE browser_id IS NULL AND (
	(dietary_notes IS NOT NULL AND dietary_notes_by_organiser = 0)
	OR (accessibility_notes IS NOT NULL AND accessibility_notes_by_organiser = 0)
	OR EXISTS (SELECT 1 FROM santa_participants p WHERE p.member_id = party_members.id)
	OR EXISTS (SELECT 1 FROM santa_assignments a WHERE a.giver_member_id = party_members.id)
	OR EXISTS (SELECT 1 FROM date_responses r WHERE r.member_id = party_members.id)
	OR EXISTS (SELECT 1 FROM award_votes v WHERE v.voter_member_id = party_members.id)
);

CREATE TABLE member_devices (
	member_id TEXT NOT NULL REFERENCES party_members(id) ON DELETE CASCADE,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	browser_id TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (party_id, browser_id)
);

CREATE INDEX member_devices_by_member ON member_devices(member_id);

-- Existing votes on party searches move from the browser id to the member ('member:<id>'), so the
-- same person voting from a second device replaces rather than adds to their vote.
UPDATE OR IGNORE category_votes SET voter_id = 'member:' || (
	SELECT m.id FROM party_members m JOIN searches s ON s.party_id = m.party_id
	WHERE s.id = category_votes.search_id AND m.browser_id = category_votes.voter_id
)
WHERE EXISTS (
	SELECT 1 FROM party_members m JOIN searches s ON s.party_id = m.party_id
	WHERE s.id = category_votes.search_id AND m.browser_id = category_votes.voter_id
);
