-- Venue business accounts and profiles.
--
-- A venue (business) signs in with the ordinary magic-link account, claims a venue from map data (by its
-- stable source key, src/shared/venue-key.ts) or creates a new one, and edits a profile that improves
-- search results. Profile data is public in search only while the venue is "live": status published AND
-- the listing is paid up or comped (ONE definition: src/worker/lib/venues.ts liveVenueSql()/isVenueLive()).
-- Billing only ever writes listing_status / listing_active_until (+ its own tables).
--
-- First publish review: a venue is published only by a site admin (never automatically). An email-domain
-- match makes the claimant the owner at once, but the venue waits in pending_review. Changing the name
-- or website of a published venue sends it back to pending_review; other edits stay live and set
-- changed_since_review so admins can see them.
--
-- Additive: new tables only.

CREATE TABLE venues (
	id TEXT PRIMARY KEY NOT NULL,
	-- Stable id of the matching map place ("osm:node/123", "osm:way/…", "osm:relation/…", "geoapify:<place_id>").
	-- NULL for venues created by a business that are not in map data.
	source_key TEXT UNIQUE CHECK (source_key IS NULL OR (length(source_key) BETWEEN 5 AND 220 AND (
		source_key GLOB 'osm:node/[1-9]*' OR source_key GLOB 'osm:way/[1-9]*' OR source_key GLOB 'osm:relation/[1-9]*' OR
		source_key GLOB 'geoapify:?*'))),
	-- The Geoapify place_id the venue was claimed from (used for later enrichment); never shown publicly.
	geoapify_place_id TEXT CHECK (geoapify_place_id IS NULL OR length(geoapify_place_id) BETWEEN 1 AND 200),
	name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
	lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
	lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
	address TEXT CHECK (address IS NULL OR length(address) BETWEEN 1 AND 300),
	website TEXT CHECK (website IS NULL OR length(website) BETWEEN 1 AND 300),
	-- The website's registrable domain (Public Suffix List, lib/venue-domain), written by the Worker with
	-- the website. Used to refuse automatic claim approval when several venues share a domain.
	website_domain TEXT CHECK (website_domain IS NULL OR length(website_domain) BETWEEN 3 AND 253),
	phone TEXT CHECK (phone IS NULL OR length(phone) BETWEEN 1 AND 40),
	venue_type TEXT NOT NULL CHECK (venue_type IN ('activities', 'food', 'drinks')),
	-- A Geoapify-style category key, e.g. "catering.pub" (see src/shared/venue-profile.ts).
	category TEXT NOT NULL CHECK (length(category) BETWEEN 1 AND 128),
	description TEXT CHECK (description IS NULL OR length(description) BETWEEN 1 AND 600),
	capacity_seated INTEGER CHECK (capacity_seated IS NULL OR capacity_seated BETWEEN 1 AND 10000),
	capacity_standing INTEGER CHECK (capacity_standing IS NULL OR capacity_standing BETWEEN 1 AND 10000),
	price_per_head_min_pence INTEGER CHECK (price_per_head_min_pence IS NULL OR price_per_head_min_pence BETWEEN 0 AND 100000000),
	price_per_head_max_pence INTEGER CHECK (price_per_head_max_pence IS NULL OR price_per_head_max_pence BETWEEN 0 AND 100000000),
	private_hire INTEGER NOT NULL DEFAULT 0 CHECK (private_hire IN (0, 1)),
	-- draft: a placeholder for a map venue with no owner yet · pending_review: waiting for a site admin
	-- (review_reason says why) · published (approved by a site admin) · rejected.
	status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_review', 'published', 'rejected')),
	-- Why the venue is in the review queue: a new venue, an owner approved by email domain, a changed name
	-- or website, a resubmission after rejection, an owner who deleted their account, or a new owner
	-- (an ownership change on a published venue always means a fresh review).
	review_reason TEXT CHECK (review_reason IS NULL OR review_reason IN ('new_venue', 'domain_match', 'changed', 'resubmitted', 'orphaned', 'new_owner')),
	-- When a site admin last approved the venue (NULL: never published).
	reviewed_at INTEGER,
	-- 1 when a manager edited the profile after the last approval (cleared by the next approval).
	changed_since_review INTEGER NOT NULL DEFAULT 0 CHECK (changed_since_review IN (0, 1)),
	-- Written by billing (and the admin "comp" toggle) only.
	listing_status TEXT NOT NULL DEFAULT 'inactive' CHECK (listing_status IN ('inactive', 'active', 'comped')),
	listing_active_until INTEGER,
	created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	CHECK (price_per_head_min_pence IS NULL OR price_per_head_max_pence IS NULL OR price_per_head_min_pence <= price_per_head_max_pence)
);

CREATE INDEX venues_live_by_location ON venues(lat, lon) WHERE status = 'published' AND listing_status <> 'inactive';
CREATE INDEX venues_by_status ON venues(status, created_at);
CREATE INDEX venues_by_website_domain ON venues(website_domain) WHERE website_domain IS NOT NULL;

-- Who may edit a venue. Exactly one owner per venue; 'manager' is reserved for invited editors (later).
-- Deleting the account removes the row (the venue stays and can be claimed again).
CREATE TABLE venue_managers (
	venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	role TEXT NOT NULL DEFAULT 'owner' CHECK (role IN ('owner', 'manager')),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (venue_id, user_id)
);

CREATE UNIQUE INDEX venue_managers_one_owner ON venue_managers(venue_id) WHERE role = 'owner';
CREATE INDEX venue_managers_by_user ON venue_managers(user_id);

-- A request to manage a map venue. (A venue created by a business is owned by its creator at once and
-- reviewed through venues.status = 'pending_review' instead.)
CREATE TABLE venue_claims (
	id TEXT PRIMARY KEY NOT NULL,
	venue_id TEXT NOT NULL REFERENCES venues(id) ON DELETE CASCADE,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	-- email_domain: auto-approved because the account's email domain matches the venue website.
	-- admin_assigned: a site admin made this account the owner directly (POST /api/admin/venues/:id/owner).
	method TEXT NOT NULL CHECK (method IN ('email_domain', 'manual', 'admin_assigned')),
	status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
	-- What the claimant tells the reviewer (role, how to verify). Shown to site admins only.
	note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
	created_at INTEGER NOT NULL,
	decided_at INTEGER,
	-- The site admin who decided (NULL for automatic approval or after that account is deleted).
	decided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	CHECK ((status = 'pending') = (decided_at IS NULL))
);

CREATE UNIQUE INDEX venue_claims_one_pending ON venue_claims(venue_id, user_id) WHERE status = 'pending';
CREATE INDEX venue_claims_by_status ON venue_claims(status, created_at);
CREATE INDEX venue_claims_by_user ON venue_claims(user_id, created_at);

-- Site-wide roles held by an account (today only 'site_admin': reviews venue claims and new venues,
-- comps listings, grants/revokes site admins). Per-resource relationships (party organiser, party
-- member, venue manager) are NOT roles: they live on parties / party_members / venue_managers.
-- No code path grants a role automatically; the first admin is inserted by hand (README).
CREATE TABLE user_roles (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	role TEXT NOT NULL CHECK (role IN ('site_admin')),
	granted_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL,
	PRIMARY KEY (user_id, role)
);

CREATE INDEX user_roles_by_role ON user_roles(role, created_at);

-- Append-only record of every role change (grant, revoke, and removal by account deletion). Ids become
-- NULL when an account is deleted; the row itself stays.
CREATE TABLE role_audit (
	id TEXT PRIMARY KEY NOT NULL,
	action TEXT NOT NULL CHECK (action IN ('grant', 'revoke', 'account_deleted')),
	role TEXT NOT NULL CHECK (role IN ('site_admin')),
	actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	target_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL
);

CREATE INDEX role_audit_by_time ON role_audit(created_at);
