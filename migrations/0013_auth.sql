-- Accounts: passwordless magic-link sign-in.
--
-- Organisers must sign in to create a party (parties.organiser_user_id); invitees may optionally add
-- an email to their membership (party_members.user_id) to use the party on other devices. Tokens are
-- never stored: magic_links and sessions keep only the SHA-256 hex of the random token.
--
-- Additive and compatible with the previously deployed code: new tables, nullable columns, indexes.

CREATE TABLE users (
	id TEXT PRIMARY KEY NOT NULL,
	-- Stored lower-cased and trimmed; the address is only ever returned to its owner (GET /api/auth/me).
	email TEXT NOT NULL UNIQUE CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email) AND email = trim(email)),
	display_name TEXT CHECK (display_name IS NULL OR length(display_name) BETWEEN 1 AND 60),
	created_at INTEGER NOT NULL,
	last_login_at INTEGER
);

CREATE TABLE magic_links (
	token_hash TEXT PRIMARY KEY NOT NULL,
	email TEXT NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(email)),
	purpose TEXT NOT NULL DEFAULT 'sign_in' CHECK (purpose IN ('sign_in')),
	-- Set when an invitee asks for a link from a party: verifying links this membership to the account.
	party_id TEXT REFERENCES parties(id) ON DELETE SET NULL,
	member_id TEXT REFERENCES party_members(id) ON DELETE SET NULL,
	-- The browser that asked for a membership link. Verifying links the membership only while that
	-- browser still owns the row, and only from the requesting browser (see login_nonce_hash).
	requester_browser_id TEXT,
	-- SHA-256 of the requesting browser's __Host-cd_login nonce cookie: a forwarded link (or one opened
	-- on another device) can sign in but never links a membership.
	login_nonce_hash TEXT,
	-- A validated same-origin relative path ("/p/<id>", "/?resume=create").
	return_to TEXT CHECK (return_to IS NULL OR (length(return_to) BETWEEN 1 AND 500 AND substr(return_to, 1, 1) = '/')),
	created_at INTEGER NOT NULL,
	expires_at INTEGER NOT NULL,
	used_at INTEGER,
	-- SHA-256 of the session the link started (set atomically with used_at).
	session_hash TEXT
);

CREATE INDEX magic_links_by_email ON magic_links(email, created_at);
CREATE INDEX magic_links_by_expiry ON magic_links(expires_at);
CREATE INDEX magic_links_by_member ON magic_links(member_id) WHERE member_id IS NOT NULL;
CREATE INDEX magic_links_by_party ON magic_links(party_id) WHERE party_id IS NOT NULL;

CREATE TABLE sessions (
	token_hash TEXT PRIMARY KEY NOT NULL,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	created_at INTEGER NOT NULL,
	-- 30 days, extended (at most once a day) while the session is used.
	expires_at INTEGER NOT NULL,
	last_seen_at INTEGER NOT NULL,
	user_agent TEXT CHECK (user_agent IS NULL OR length(user_agent) <= 200)
);

CREATE INDEX sessions_by_user ON sessions(user_id);
CREATE INDEX sessions_by_expiry ON sessions(expires_at);

-- Fixed windows for magic-link requests (hourly per email / IP / globally, daily per email). Keys are
-- '<kind>:<sha256>' (or 'global'), never a raw email or IP.
CREATE TABLE auth_rate_limits (
	key TEXT NOT NULL,
	window_start INTEGER NOT NULL,
	count INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (key, window_start)
);

CREATE INDEX auth_rate_limits_by_window ON auth_rate_limits(window_start);

-- A member may belong to an account; then any signed-in device is that member. One membership per
-- account per party.
ALTER TABLE party_members ADD COLUMN user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX party_members_by_user ON party_members(party_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX party_members_user_lookup ON party_members(user_id) WHERE user_id IS NOT NULL;

-- The organiser's account. NULL for legacy parties, which still use the X-Party-Admin token until the
-- organiser claims them (POST /api/parties/:id/claim-organiser rotates the token to an unusable value).
ALTER TABLE parties ADD COLUMN organiser_user_id TEXT REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX parties_by_organiser ON parties(organiser_user_id) WHERE organiser_user_id IS NOT NULL;
