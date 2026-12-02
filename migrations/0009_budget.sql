-- Budget & kitty: shared expenses split between party members, recorded settle-up payments and an
-- optional organiser budget plan. All money is integer minor units ("pence") in the party currency.

CREATE TABLE expenses (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	description TEXT NOT NULL CHECK (length(description) BETWEEN 1 AND 100),
	amount_pence INTEGER NOT NULL CHECK (amount_pence > 0 AND amount_pence <= 10000000),
	-- No ON DELETE action: someone with expenses, shares or payments cannot be removed from the party
	-- (that would silently erase money). NO ACTION (not RESTRICT) is checked at statement end, so
	-- deleting the whole party still cascades through parties → expenses/payments and party_members.
	paid_by_member_id TEXT NOT NULL REFERENCES party_members(id),
	category TEXT NOT NULL CHECK (category IN ('venue', 'food', 'drinks', 'activity', 'deposit', 'gifts', 'transport', 'other')),
	split_mode TEXT NOT NULL CHECK (split_mode IN ('equal', 'exact')),
	created_by_member_id TEXT REFERENCES party_members(id) ON DELETE SET NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX expenses_by_party ON expenses(party_id, created_at);

-- Resolved per-member shares. When written they always sum exactly to the expense amount.
CREATE TABLE expense_shares (
	expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
	member_id TEXT NOT NULL REFERENCES party_members(id),
	share_pence INTEGER NOT NULL CHECK (share_pence >= 0 AND share_pence <= 10000000),
	PRIMARY KEY (expense_id, member_id)
);

CREATE INDEX expense_shares_by_member ON expense_shares(member_id);

-- Settle-ups: "from" handed "to" some money outside the app.
CREATE TABLE payments (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	from_member_id TEXT NOT NULL REFERENCES party_members(id),
	to_member_id TEXT NOT NULL REFERENCES party_members(id),
	amount_pence INTEGER NOT NULL CHECK (amount_pence > 0 AND amount_pence <= 10000000),
	created_by_member_id TEXT REFERENCES party_members(id) ON DELETE SET NULL,
	-- Client-generated idempotency key, so "Mark as paid" tapped twice (or by both people) records once.
	request_id TEXT CHECK (request_id IS NULL OR length(request_id) = 36),
	created_at INTEGER NOT NULL,
	CHECK (from_member_id <> to_member_id),
	UNIQUE (party_id, request_id)
);

CREATE INDEX payments_by_party ON payments(party_id, created_at);
CREATE INDEX payments_by_from ON payments(from_member_id);
CREATE INDEX payments_by_to ON payments(to_member_id);

-- Organiser's planned spend, compared against actual expenses by category.
CREATE TABLE budget_plan (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
	estimated_pence INTEGER NOT NULL CHECK (estimated_pence >= 0 AND estimated_pence <= 10000000),
	category TEXT NOT NULL CHECK (category IN ('venue', 'food', 'drinks', 'activity', 'deposit', 'gifts', 'transport', 'other')),
	created_at INTEGER NOT NULL
);

CREATE INDEX budget_plan_by_party ON budget_plan(party_id, created_at);
CREATE INDEX expenses_by_paid_by ON expenses(paid_by_member_id);
CREATE INDEX expenses_by_created_by ON expenses(created_by_member_id);
