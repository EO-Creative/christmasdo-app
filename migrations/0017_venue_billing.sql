-- Stripe billing for venue listings: £10 per venue per month (src/shared/venue-profile.ts
-- LISTING_PRICE_PENCE_PER_MONTH), one Stripe subscription per venue. See src/worker/lib/billing.ts.
--
-- Billing only ever writes venues.listing_status / venues.listing_active_until (derived from
-- venue_subscriptions.entitled_until) and these tables. It never publishes a venue.
--
-- Test and live mode are kept apart by `livemode`: Stripe ids from one mode don't exist in the other,
-- and test-mode payments never make a listing public unless BILLING_TEST_LISTINGS_LIVE="true".
--
-- Additive: new tables only.

-- The Stripe customer that pays for an account's listings (one per account per mode).
CREATE TABLE billing_customers (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	livemode INTEGER NOT NULL CHECK (livemode IN (0, 1)),
	stripe_customer_id TEXT NOT NULL UNIQUE CHECK (length(stripe_customer_id) BETWEEN 5 AND 255 AND stripe_customer_id GLOB 'cus_?*'),
	created_at INTEGER NOT NULL,
	PRIMARY KEY (user_id, livemode)
);

-- A Checkout Session we created. The webhook maps a session/subscription to a venue through THIS row
-- (never through Stripe metadata alone). At most one open checkout per venue (race-safe: two tabs
-- clicking "Start listing" share one session). The row outlives the account and the venue (ids → NULL),
-- so a payment completed after the payer deleted their account (or the venue went) is recognised and
-- the subscription cancelled.
CREATE TABLE billing_checkouts (
	id TEXT PRIMARY KEY NOT NULL,
	venue_id TEXT REFERENCES venues(id) ON DELETE SET NULL,
	user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	livemode INTEGER NOT NULL CHECK (livemode IN (0, 1)),
	stripe_customer_id TEXT NOT NULL CHECK (length(stripe_customer_id) BETWEEN 5 AND 255),
	stripe_session_id TEXT UNIQUE CHECK (stripe_session_id IS NULL OR length(stripe_session_id) BETWEEN 5 AND 255),
	url TEXT CHECK (url IS NULL OR length(url) BETWEEN 10 AND 2000),
	status TEXT NOT NULL CHECK (status IN ('open', 'complete', 'expired')),
	stripe_subscription_id TEXT CHECK (stripe_subscription_id IS NULL OR length(stripe_subscription_id) BETWEEN 5 AND 255),
	expires_at INTEGER NOT NULL,
	created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX billing_checkouts_one_open ON billing_checkouts(venue_id) WHERE status = 'open';
CREATE INDEX billing_checkouts_by_user ON billing_checkouts(user_id, status);

-- One row per Stripe subscription (one subscription = one venue's listing). The subscription stays
-- with the account that pays (user_id) even if that account stops managing the venue; the listing then
-- continues until the payer cancels (site admins see the payer). A deleted venue keeps the row
-- (venue_id → NULL) so late webhooks still resolve; account deletion cancels the account's
-- subscriptions first (lib/billing.ts cancelBillingForAccountDeletion).
CREATE TABLE venue_subscriptions (
	id TEXT PRIMARY KEY NOT NULL,
	venue_id TEXT REFERENCES venues(id) ON DELETE SET NULL,
	user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
	livemode INTEGER NOT NULL CHECK (livemode IN (0, 1)),
	stripe_customer_id TEXT NOT NULL CHECK (length(stripe_customer_id) BETWEEN 5 AND 255),
	stripe_subscription_id TEXT NOT NULL UNIQUE CHECK (length(stripe_subscription_id) BETWEEN 5 AND 255 AND stripe_subscription_id GLOB 'sub_?*'),
	status TEXT NOT NULL CHECK (status IN ('incomplete', 'incomplete_expired', 'trialing', 'active', 'past_due', 'canceled', 'unpaid', 'paused')),
	-- Ms. End of the current billing period, as Stripe reports it.
	current_period_end INTEGER,
	cancel_at_period_end INTEGER NOT NULL DEFAULT 0 CHECK (cancel_at_period_end IN (0, 1)),
	-- Ms. What this subscription pays for (lib/billing.ts entitledUntil). venues.listing_active_until is the
	-- MAX over the venue's rows in the mode that counts (live keys: live rows; test keys: none unless
	-- BILLING_TEST_LISTINGS_LIVE). NULL: nothing (never paid). canceled/incomplete_expired are terminal.
	entitled_until INTEGER,
	-- Why WE ended (or set to end) it, for site admins: a second subscription for a venue that already had
	-- one (cancelled + refunded), paid after the payer/venue was deleted, or an admin comp/rejection
	-- (cancels at period end). NULL: ended by the customer or Stripe, or still running.
	ended_reason TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('duplicate', 'payer_gone', 'comped', 'rejected')),
	refund_status TEXT CHECK (refund_status IS NULL OR refund_status IN ('refunded', 'not_needed', 'failed')),
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);

CREATE INDEX venue_subscriptions_by_venue ON venue_subscriptions(venue_id, created_at);
CREATE INDEX venue_subscriptions_by_user ON venue_subscriptions(user_id, created_at);

-- Webhook events already processed (idempotent replay). Pruned after 30 days (Stripe retries for 3).
CREATE TABLE stripe_events (
	id TEXT PRIMARY KEY NOT NULL CHECK (length(id) BETWEEN 5 AND 255),
	type TEXT NOT NULL CHECK (length(type) BETWEEN 1 AND 100),
	received_at INTEGER NOT NULL
);

CREATE INDEX stripe_events_by_time ON stripe_events(received_at);
