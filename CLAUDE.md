# Christmas Do — engineering guide

Christmas Do (christmasdo.app) is an office Christmas party planner. A **party** is the central object;
features (venues, guests, budget, …) are **tabs** of a party. React + Vite front end, Hono API on
Cloudflare Workers, Cloudflare D1 (SQLite), Workers AI.

## Commands

```bash
npm test        # node --test (Node ≥ 22.13; .test.mjs files import .ts via type stripping)
npm run lint    # eslint, must report 0 errors
npm run build   # tsc -b && vite build
npm run dev     # Vite + local Worker; first run: npx wrangler d1 migrations apply christmasdo-db --local
```

Never run `--remote` wrangler commands or `wrangler deploy` from a feature branch. Pushes to `main`
autodeploy via Workers Builds; remote D1 migrations are applied manually **before** the push (see README).

## Layout

```
migrations/NNNN_name.sql          D1 schema, applied in filename order
src/shared/                       code used by both Worker and client (search-intent.ts; venue-key.ts sourceKey;
                                  venue-domain.ts email-domain verification; venue-profile.ts limits/categories/DTOs)
src/worker/
  index.ts                        entry: mounts route modules from ONE list (routeModules)
  types.ts                        AppEnv / WorkerBindings (DB, AI, GEOAPIFY_API_KEY, STRIPE_* secrets)
  lib/http.ts                     apiError(), requireDb(), readJsonObject(), rejectUnknownKeys(), noStore()
  lib/validation.ts               isRecord, isValidUuid, requiredText/optionalText, date/time/lat/lon checks
  lib/party-auth.ts               requireParty/requireAdmin/getMember/requireMember/isAdmin, token hashing
  lib/auth.ts                     accounts: getSessionUser/requireUser, session cookie, email/returnTo validation
  lib/mailer.ts, lib/auth-email.ts  sendMail() over the EMAIL send_email binding; the sign-in email
  lib/parties.ts                  PartyRow/PartyMemberRow types, DTO mappers, MAX_PARTY_MEMBERS
  lib/members.ts                  onAppSql()/isOnApp(): the ONE definition of "on the app" (not a device-less guest)
  lib/money.ts                    formatPence() for human-readable money in error messages
  lib/geoapify.ts, lib/search-snapshot.ts   venue search internals
  lib/venues.ts                   venue business profiles: liveVenueSql()/isVenueLive() (the ONE listing rule),
                                  requireVenueManager, profile validation, search merge, account-deletion rules
  lib/venue-places.ts             fetchPlaceDetails()/fetchPlaceProperties(): trusted Geoapify Place Details for one place
  lib/venue-details.ts, lib/venue-web.ts   "More about this venue" enrichment (see below); safe page fetching
  lib/site-roles.ts               isSiteAdmin/requireSiteAdmin (user_roles), roleAuditStatement()
  lib/billing.ts, lib/stripe.ts   venue listing billing (Stripe Checkout/portal/webhook), see "Venue listing billing"
  routes/                         one Hono sub-app per area: auth, locations, interpret, venues, searches, parties,
                                  business (/api/business: venue claims/profiles), admin (/api/admin: site admins),
                                  billing (/api/billing + /api/stripe/webhook)
  test-support/sqlite-d1.mjs      D1 adapter on node:sqlite for tests (all migrations applied)
  test-support/auth.mjs           callApi(), signIn(), fakeEmail(), makeLegacyParty() for tests
  test-support/stripe.mjs         fakeStripe() (no network), stripeEvent(), postWebhook() signed like Stripe
src/react-app/
  App.tsx                         shell + route switch; lib/router.ts is the tiny router
  index.css                       DESIGN TOKENS (colours, type, spacing, radii, shadows; light + dark)
  styles/components.css           SHARED CLASSES (.card, .btn, .field, .pill, .stat, .alert, …)
  components/                     shared UI: Link, LocationCombobox, CopyLinkField, SiteHeader, Snowfall
  lib/                            api.ts (requestJson), storage.ts (browser id, admin tokens), format.ts, hooks.ts
                                  (format.ts: formatLongDate/formatShortDate/formatDateTime — use them for every date)
  auth/                           AuthProvider/useAuth, SignInForm, /sign-in, /auth/verify, /account, header AccountMenu
  landing/                        "/" landing + create-party form (signed-out drafts resume after sign-in)
  party/                          PartyProvider/party-context (PartyContext), PartyPage, JoinPrompt, Overview, tabs.tsx
  venues/                         VenueFinder (standalone + embedded), VenuesTab, VenuesOverviewCard, map,
                                  VenueProfileBits (verified profile on result cards, "Is this your venue?"),
                                  VenueMoreDetails (lazy "More about this venue" panel + organiser price report)
  business/                       /business pages: BusinessPage, ClaimVenuePage, NewVenuePage, VenueEditorPage,
                                  BusinessAdminPage, ListingStatusCard (listing state + Start listing/Manage billing),
                                  business-api.ts
```

### Routes

| URL | View |
| --- | --- |
| `/` | Landing (create party, recently viewed parties) |
| `/venues`, legacy `/?share=<searchId>` | Standalone venue finder; `?share=` opens a shared shortlist |
| `/p/:partyId` | Party overview tab |
| `/p/:partyId/:tabId` | Any registered tab |
| `/p/:partyId#admin=<token>` | Legacy organiser link (unclaimed parties only): token is stored in localStorage and stripped from the URL |
| `/sign-in?returnTo=<path>` | Request a magic link |
| `/auth/verify?token=<token>` | Magic link target: strips the token, POSTs it, then goes to `returnTo` (default `/account`) |
| `/account` | Profile, parties, sign out, delete account |
| `/business` | For venues: what profiles do, listing price, the account's venues and claims |
| `/business/claim?sourceKey=&placeId=&name=` | Claim a map venue (linked from "Is this your venue?" on result cards) |
| `/business/venues/new`, `/business/venues/:venueId` | Add a venue not in map data; edit a venue's profile (managers) |
| `/business/admin` | Site admins: claim/new-venue review, comp listings, grant/revoke site admins |

Cloudflare serves `index.html` for unknown navigation paths (`not_found_handling: single-page-application`).

### Identity and auth model

- **Users and sessions** (0013): passwordless magic links (`/api/auth/*`, routes/auth.ts). `users` (email,
  lower-cased, only ever returned to its owner by `GET /api/auth/me`), `sessions` (cookie
  `__Host-cd_session`, 30 days, sliding), `magic_links` (15 minutes, single use). Tokens are stored as
  SHA-256 only. Resolve the caller with `getSessionUser(c)` (cached per request, never throws) or
  `requireUser(c)` (401). Never log emails or tokens; party/guest DTOs may expose `hasAccount` at most.
- **Site roles vs relationships.** A site-wide *role* lives in `user_roles` (0014; only `site_admin` today),
  checked with `isSiteAdmin(c)`/`requireSiteAdmin(c)` (lib/site-roles.ts, cached per request). Every
  grant/revoke/account deletion writes a `role_audit` row in the same batch (`roleAuditStatement`). No code
  path grants a role automatically (the first admin is a manual SQL insert, README); the last admin can't
  be revoked or delete their account. Party organiser (`parties.organiser_user_id`), party member
  (`party_members.user_id`) and venue manager (`venue_managers`) are per-resource *relationships*, not
  roles — never model them as user types.
- **Accounts are required for organisers, optional for invitees.** `parties.organiser_user_id` is the
  organiser; `party_members.user_id` links a member to an account (unique per party). A signed-in user is
  their member on every device. Membership is linked only by joining while signed in, by claiming a
  guest row while signed in, or by a magic link requested with `{ partyId, memberId }` for the caller's
  own membership — never silently because a browser matches, and never by renaming. Explicit paths:
  `POST /members/me/link-account` (signed in, this browser's account-less row) and the verify page's
  "Yes, that's me" (only for a link opened in the browser that requested it — `__Host-cd_login` nonce —
  while that browser still owns the row). Verify never adds `member_devices` rows. Unlinking/re-opening a
  member revokes pending links (`magic_links.member_id = NULL`); sign-out detaches this browser from the
  account's memberships. `hasAccount` is returned for `me` and, for every member, to the organiser only. `browserMember` (GET party, caller only)
  is this browser's own place when it differs from the signed-in account's; the client blocks the party
  until the person chooses (party/IdentityBanners.tsx).
- **CSRF**: every non-GET `/api/*` request with an `Origin` header must come from this origin or
  https://christmasdo.app, a `Sec-Fetch-Site` header must be `same-origin`/`none`, and any body must be
  `Content-Type: application/json` (415 otherwise) — index.ts middleware. Tests that post bodies must set it.
  The one exemption is `POST /api/stripe/webhook` (exact path; authenticated by its Stripe signature).
- Member resolution lives in ONE place: `resolveMember(db, partyId, userId, browserId)` (party-auth.ts),
  used by `getMember` and shortlist votes.
- **Browser id**: random UUID in localStorage `christmasdo-voter-id` (`getBrowserId()`), sent as
  `X-Browser-Id`. It is also the shortlist `voterId`. Lightweight, link-based identity, not sign-in.
- **Member**: a `party_members` row binding a browser id and/or an account to a display name. `me` in the client. `getMember`
  checks the signed-in account's membership first, then the browser (a browser row owned by a *different* account is ignored). A member
  may have extra devices in `member_devices` (0012; e.g. the organiser's phone, linked via the organiser
  link `#admin=<token>&member=<memberId>` → `POST /members/:id/devices`). Always resolve the caller with
  `getMember` and test "on the app" with `onAppSql()`/`isOnApp()` (lib/members.ts; rows for `isOnApp` need `hasDeviceSql() AS has_device`) — never `browser_id IS NOT NULL`.
- **Claiming**: organiser-added rows (`browser_id` NULL) are offered as "I'm <name>" only while
  `claimable = 1`. A claim sets it to 0 and a self-leave keeps it 0, so nobody inherits someone else's
  RSVP, notes, budget or Secret Santa match; only the organiser re-opens a row (`/guests/:id/unlink`
  with `{ reopen: true }`, which also clears notes the member wrote). Unlinking/leaving is refused while
  the member is in a drawn Secret Santa.
- **Venue votes** on a party's search are stored per member (`member:<memberId>`), so a member's devices
  share one vote; standalone searches stay per browser.
- **Organiser/admin**: `isAdmin(c, party)` is true for the signed-in `organiser_user_id`. Legacy parties
  (`organiser_user_id IS NULL`, created before accounts) still accept the `X-Party-Admin` token
  (localStorage `christmasdo-admin:<partyId>`, SHA-256 stored) until `POST /api/parties/:id/claim-organiser`
  ties them to the account and rotates the hash to an unusable value. New parties get no token at all.
  Features never check tokens or sessions themselves: use `requireAdmin`/`isAdmin`/`getMember`, which
  handle both. Membership does **not** imply admin. With a legacy token, admin does not imply
  membership; a signed-in organiser is normally also their own member.
- **Deleting a party** (`DELETE /api/parties/:id`, organiser) cascades through every feature table and
  deletes the party's venue searches; keep new feature tables cascading from `parties`.
- Anyone with the party id can read it and join. Treat party data as visible to everyone invited.
- **Member removal is guarded by foreign keys.** Feature tables that must not lose data when someone
  leaves (budget expenses/shares/payments, Secret Santa assignments) reference `party_members` with the
  default `NO ACTION` (never `RESTRICT`, which breaks the party-delete cascade). `DELETE
  /members/:memberId` turns the resulting FK failure into a friendly 409. Use `ON DELETE CASCADE` only
  for data that may safely vanish with the member. A non-organiser "leaving" a guest row the organiser
  added only unlinks their device (Guests & RSVP).
- Member order is `created_at ASC, rowid ASC` (join order, deterministic for same-millisecond joins).

### Venue business profiles (0014)

- **Identity**: every venue search result has `sourceKey` (src/shared/venue-key.ts: `osm:node|way|relation/<id>`
  from `datasource.raw`, else `geoapify:<place_id>`; `isVenueSourceKey()` validates). `venues.source_key`
  (UNIQUE, NULL for venues created by a business) joins profiles to map places. Results cached before
  0014 lack it for up to 12 hours.
- **Tables**: `venues` (profile + `website_domain` + `status` draft|pending_review|published|rejected +
  `review_reason`/`reviewed_at`/`changed_since_review` + `listing_status` inactive|active|comped +
  `listing_active_until` ms), `venue_managers` (one `owner` per venue, partial unique index; `manager`
  reserved for invited editors), `venue_claims` (email_domain|manual|admin_assigned,
  pending|approved|rejected, `decided_by_user_id`).
- **First publish review** (the rule): only a site admin publishes a venue — `POST /api/admin/venues/:id/review`
  approve, or approving a manual claim on a `draft` map venue. Nothing else sets `status = 'published'`.
  An email-domain match makes the claimant owner at once, but the venue waits in `pending_review`
  (`review_reason = 'domain_match'`); new venues wait as `'new_venue'`. On a published venue, changing
  the **name or website** sends it back to `pending_review` (`'changed'`); other edits stay live and set
  `changed_since_review` (cleared on approval). An owner deleting their account leaves owned venues in
  `pending_review` (`'orphaned'`) with a comp dropped; admins reassign with `POST /api/admin/venues/:id/owner`.
  Any ownership change on a published venue (domain claim, admin assignment, transfer) sends it back to
  `pending_review` (`'domain_match'` / `'new_owner'`).
  Admins see `review.reason` in the queue.
- **Live = public**: `liveVenueSql(alias)` / `isVenueLive(row)` in lib/venues.ts are the ONLY definition:
  `status = 'published'` AND (`listing_status = 'comped'` OR (`'active'` AND `listing_active_until` > now)).
  **Billing** (below) only writes `listing_status`/`listing_active_until` (and its own tables); it must
  not re-implement the rule.
- **Shared searches**: snapshot and shortlist venues are client-supplied, so `stripProfileFields`
  (src/shared/venue-profile.ts, `PROFILE_RESULT_KEYS`) removes every profile key on save, and
  `GET /api/searches/:id` re-applies current live profiles with `applyLiveProfiles()` (augment only).
  A matched entry's displayed identity (name, address, website, phone, position, category, capacity/price
  tags, distance) is replaced from the trusted profile row, so a forged entry with a real sourceKey can't
  borrow the "Verified venue" badge.
  Add any new profile-derived result key to `PROFILE_RESULT_KEYS`.
- **Search merge**: routes/venues.ts calls `withVenueProfiles()` after `getCachedVenueResults`, so profile
  edits and listing changes are never cached. Matching results gain `venueId, verified, description,
  capacitySeated, capacityStanding, pricePerHead {minPence,maxPence}, privateHire` (additive); a profile
  capacity below the group size drops the result; unmatched live profiles inside the radius, of a
  requested type (and category when the search narrowed it) are injected as `id: "venue:<uuid>"` (≤ 5 per type).
- **Claims**: `POST /api/business/claims { sourceKey, placeId, note? }` re-reads the place with
  `fetchPlaceDetails` (never trusts client data), checks it is that sourceKey, creates a `draft` venue
  row if needed, and grants ownership automatically only when there's no owner,
  `emailMatchesWebsite(email, freshWebsite)` holds (src/shared/venue-domain.ts: registrable domains from
  the Public Suffix List via `tldts`, ICANN + private sections, failing closed; free webmail and shared
  platforms never match), and no other venue uses that domain (`venues.website_domain`, or a nearby map
  place via `nearbyPlaceSharesDomain`; a provider error counts as shared). Otherwise pending for
  `/api/admin`. Claim decisions are race-safe (every effect guarded by "this decision approved the
  claim"; the one-owner index aborts a conflicting batch) and respect the venue limit unless
  `overrideLimit`. The claim page shows the server-resolved name (`GET /api/business/places/:placeId`). New venues (`POST /api/business/venues`) are owned by their creator at once and start
  `pending_review`. Claims + creates: 10 per account per day (`auth_rate_limits`), 5 pending claims,
  20 venues per account.
- **Enrichment** should key on `venues.source_key` / `geoapify_place_id` and may reuse
  `fetchPlaceDetails`/`placeDetailsFromProperties`. Never expose manager/claimant emails outside
  `/api/admin`. Photos are not supported yet.

### Venue details (0016)

- `GET /api/venues/details?key=<sourceKey | venue:<uuid>>&placeId=<place_id>` (routes/venue-details.ts, anonymous)
  returns `VenueDetailsDto` (src/shared/venue-details.ts). Per field, first source wins: **live profile** (read
  live, never cached) → OSM tags via Place Details → the venue homepage's meta/og description → Wikipedia
  summary (CC BY-SA, attributed) → Workers AI sentence from those facts only (validated, "AI summary").
  Price: profile, else organiser reports (unverified, shown as such): only from organiser accounts ≥ 7 days old,
  for parties whose date has passed or whose itinerary links the venue; one value per account; ≥ 3 accounts;
  the interquartile range is shown.
- Enrichment (lib/venue-details.ts) is cached in `venue_details_cache` (30 days; not found 3 days; provider
  error 15 min; `pending` row = per-venue lock, never pruned while live; ≤ 5000 rows). Uncached lookups: 400/day
  site-wide, 30/hour per /24 or /64 and 60/hour per IPv6 /48 (`auth_rate_limits`); AI summaries 200/day
  (`venue_details_usage`). A client-supplied placeId must resolve to the requested osm: key or nothing is
  cached (not even "not found"); geoapify:<id> keys use their own id.
- Outbound pages (lib/venue-web.ts): `safePublicUrl` (http(s), DNS names only, default ports, no credentials),
  never christmasdo.app or the request's host, ≤ 3 hand-followed redirects re-validated per hop, robots.txt per
  origin (5xx = disallow; linear-time wildcard matching, never RegExp), 256 KB cap, UA
  `ChristmasDoBot/1.0 (+https://christmasdo.app)` — never add contact emails. Fetched text only, never HTML.
- `/api/parties/:partyId/venue-prices` (organiser): GET / PUT `{ venueKey, pricePerHeadPence }` / DELETE
  `?venueKey=`; the venue must be in one of the party's recent searches; ≤ 20 per party; cascades with the party.

### Venue listing billing (0017, Stripe)

- £10 per venue per month (`LISTING_PRICE_PENCE_PER_MONTH`), one Stripe subscription per venue, paid by the
  account that starts it. lib/billing.ts (rules), lib/stripe.ts (plain-fetch REST client, form encoding,
  `Idempotency-Key` on creates, WebCrypto webhook signatures), routes/billing.ts (`/api/billing`,
  `/api/stripe/webhook`). Secrets `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`; without BOTH every
  billing endpoint answers 503 "Billing isn't set up yet" and the UI shows "coming soon" (comps still work).
  The Price is found/created by lookup key `venue_listing_monthly_gbp_<pence>` — no dashboard product setup.
- **Tables**: `billing_customers` (user → Stripe customer, per `livemode`), `billing_checkouts` (our row,
  created BEFORE redirecting; one `open` per venue), `venue_subscriptions` (venue, payer `user_id`,
  status, `current_period_end`, `cancel_at_period_end`, `entitled_until`), `stripe_events` (processed ids,
  pruned after 30 days). Test and live mode rows are kept apart by `livemode`.
- **Trust**: the webhook verifies `Stripe-Signature` (HMAC-SHA256 over `${t}.${rawBody}`, any v1, 5-minute
  tolerance) and is the ONLY path exempt from the CSRF middleware (`STRIPE_WEBHOOK_PATH`, exact match).
  A subscription is mapped to a venue only through OUR `billing_checkouts` row (metadata `checkout_id` is a
  pointer, accepted only when the Stripe customer matches). Every event re-reads the subscription from
  Stripe (`syncSubscription`), so replays and out-of-order delivery converge; failures answer 500 and
  aren't recorded, so Stripe retries. `canceled`/`incomplete_expired` are terminal: every UPDATE (and
  the insert's ON CONFLICT) is guarded so a stale read never revives a row.
- **Entitlement** (`entitledUntil`): Stripe moves the period forward when it bills a renewal, so an unpaid
  renewal's current period is the UNPAID one. active/trialing → period end + 3 days' grace (no grace once
  set to cancel); past_due → period START + grace; unpaid → period start; canceled → when it ended;
  incomplete/paused → nothing. `recomputeListingStatement` sets `listing_active_until` = MAX(`entitled_until`)
  over rows in the counting mode and `listing_status` active/inactive, never touching a comp and never
  publishing (a venue in review may subscribe; it shows once approved).
- **Mode** (`listingMode`): live keys → only live rows count; test keys → NO rows count (test card 4242
  must not buy a public listing), unless the var `BILLING_TEST_LISTINGS_LIVE="true"` (local dev/demo).
  The one-per-venue rule and GET /api/billing look at the configured mode only.
- **One per venue**: a stale open checkout is settled with Stripe (expired, or linked if it was paid)
  before a new one starts; if a second subscription still gets linked to a venue that has a current one,
  `syncSubscription` cancels it at once, refunds its latest paid invoice (`payment_intent`/`charge`, via
  `expand[]=payments` on new API versions) and flags it (`ended_reason = 'duplicate'`, `refund_status`).
  The same cancel + refund applies when the payer or venue is gone (`'payer_gone'`).
- **Admin comp / reject** of a venue with a renewing subscription answers 409 naming the payer until the
  request repeats with `cancelSubscription: true`; then the subscription is set to cancel at period end
  (`ended_reason` 'comped'/'rejected', shown to the payer as `endingReason`). The client confirms with
  `window.confirm` (business-api.ts `withBillingConfirmation`).
- **Ownership**: the subscription stays with the payer. If the payer stops managing the venue, the listing
  continues until they cancel (they still see it in GET /api/billing and the portal; admins see the payer
  in /api/admin/venues). The new owner sees "paid by a previous manager" and can start their own once it ends.
- **Account deletion** (after the organiser/last-admin checks) expires the account's open checkouts,
  cancels (immediately, no proration) every current subscription it pays for or of a venue deleted with
  it, and deletes its Stripe customer, BEFORE the deletion batch; if Stripe can't be reached it answers 503
  and nothing is deleted. Any subscription that still surfaces with its payer gone (rows keep
  `user_id`/`venue_id` NULL) is cancelled and refunded on its next event.
- **Later decisions**: Stripe Tax (extra fees; prices are a flat £10 today, no VAT line) and promotion.
  A paid "promoted" placement would be a separate product: its own subscription rows (or a `kind` column
  on `venue_subscriptions`) feeding a `venues.promoted_until`/`promotion_rank`, written only by billing
  like `listing_active_until`, and read in ONE place next to `liveVenueSql` — `loadLiveProfilesNear`/
  `mergeVenueProfiles` (lib/venues.ts) would sort promoted live venues first within the injected and
  matched results, labelled "Promoted". Never let promotion bypass `liveVenueSql` or the capacity filter.

### API conventions

- JSON in and out. Errors are always `{ "error": "Human readable sentence." }` with a meaningful status
  (400 invalid, 403 not allowed, 404 missing, 409 conflict/limit, 413 too large, 503 storage unavailable).
- Reads that depend on the caller or change often: call `noStore(c)` (`Cache-Control: no-store`).
- Validate every field strictly (type, trimmed length, format, range); reject unknown body keys with
  `rejectUnknownKeys`. Never return `admin_token_hash` or `browser_id`.
- Bound everything (rows per party, body size, string lengths) — see `MAX_PARTY_MEMBERS`.
- D1 allows at most **100 bound parameters per statement**: pass lists as one JSON parameter
  (`… IN (SELECT value FROM json_each(?))`), never one `?` per item. The test D1 adapter enforces the limit.
- IDs are `crypto.randomUUID()`; timestamps are `Date.now()` integers (`created_at`, `updated_at`).
- Throw `apiError(status, message)` from handlers and helpers; Hono turns it into the JSON response.
- Existing venue/search routes keep their original inline style; do not change their response shapes.

## How to add a party feature

Example: a "Wishlist" tab. Replace names as needed. Keep everything for the feature in its own files.

### 1. Migration

Create `migrations/NNNN_<feature>.sql` with the number assigned to you (0005 = parties; 0006 = Guests & RSVP;
coordinate the next numbers). Reference parties with a cascade, add CHECK constraints, index by party:

```sql
CREATE TABLE wishlist_items (
	id TEXT PRIMARY KEY NOT NULL,
	party_id TEXT NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
	member_id TEXT REFERENCES party_members(id) ON DELETE SET NULL,
	title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
	created_at INTEGER NOT NULL
);
CREATE INDEX wishlist_items_by_party ON wishlist_items(party_id, created_at);
```

To extend members, `ALTER TABLE party_members ADD COLUMN …` (nullable or with a DEFAULT). Never edit an
existing migration. Apply locally with `npx wrangler d1 migrations apply christmasdo-db --local`.

### 2. Route module + one-line mount

`src/worker/routes/wishlist.ts`:

```ts
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { requireAdmin, requireMember } from "../lib/party-auth.ts";
import { requiredText } from "../lib/validation.ts";

/** Mounted at /api/parties/:partyId/wishlist */
export const wishlistRoutes = new Hono<AppEnv>();

wishlistRoutes.get("/", async (c) => {
	const member = await requireMember(c, c.req.param("partyId")!); // 400/404/403 handled for you
	const { results } = await requireDb(c).prepare(
		"SELECT id, title FROM wishlist_items WHERE party_id = ? ORDER BY created_at LIMIT 500",
	).bind(member.party_id).all<{ id: string; title: string }>();
	noStore(c);
	return c.json({ items: results });
});

wishlistRoutes.post("/", async (c) => {
	const member = await requireMember(c, c.req.param("partyId")!);
	const body = await readJsonObject(c);
	rejectUnknownKeys(body, ["title"]);
	const title = requiredText(body.title, "Title", { max: 120 });
	const id = crypto.randomUUID();
	await requireDb(c).prepare("INSERT INTO wishlist_items (id, party_id, member_id, title, created_at) VALUES (?, ?, ?, ?, ?)")
		.bind(id, member.party_id, member.id, title, Date.now()).run();
	return c.json({ item: { id, title } }, 201);
});

wishlistRoutes.delete("/:itemId", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!); // organiser only
	// …validate itemId with isValidUuid, delete WHERE id = ? AND party_id = ?, 404 if no change
	throw apiError(501, "Not implemented yet.");
});
```

Then add **one line** to `routeModules` in `src/worker/index.ts`:

```ts
["/api/parties/:partyId/wishlist", wishlistRoutes],
```

Auth helpers (`src/worker/lib/party-auth.ts`):

| Helper | Returns | Throws |
| --- | --- | --- |
| `requireParty(c, partyId)` | `PartyRow` | 400 bad id, 404 missing |
| `requireMember(c, partyId)` | caller's `PartyMemberRow` | 400/404, 403 "Join this party first." |
| `getMember(c, partyId)` | row or `undefined` | 400 malformed `X-Browser-Id` |
| `requireAdmin(c, partyId)` | `PartyRow` | 400/404, 403 unless the caller is the organiser |
| `isAdmin(c, party)` | `boolean` (session organiser, or legacy token on unclaimed parties) | never |
| `getSessionUser(c)` / `requireUser(c)` (lib/auth.ts) | signed-in user or `null` | `requireUser`: 401 |
| `requireBrowserId(c)` / `getBrowserId(c)` | browser UUID | 400 missing/malformed |

Always scope queries by `party_id` from the helper result, never from the request body.

### 3. Tests (harness)

Add `src/worker/<feature>.test.mjs`. Use the real-SQL harness; `parties.test.mjs` shows the full pattern.
Use `callApi` from `test-support/auth.mjs` as your `call()` helper: `POST /api/parties` without a
credential signs in a fresh organiser and returns that session cookie as `data.adminToken`, which you pass
back as `adminToken` (a cookie is sent as `Cookie`, a legacy token as `X-Party-Admin`). `signIn(DB)` gives a
session cookie, `fakeEmail()` a capturing EMAIL binding, `makeLegacyParty(DB, id)` a pre-accounts party.

```js
import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { callApi } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const browserId = "11111111-1111-4111-8111-111111111111";

test("members can add wishlist items", async () => {
	const DB = createTestD1(); // fresh in-memory DB, every migration applied, foreign keys on
	const created = await callApi(DB, "POST", "/api/parties", { browserId, body: { name: "Test Do", organiserName: "Olivia" } });
	const { party, adminToken } = created.data; // adminToken: the organiser's session cookie

	const response = await app.request(`/api/parties/${party.id}/wishlist`, {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Browser-Id": browserId },
		body: JSON.stringify({ title: "Mince pies" }),
	}, { DB });
	assert.equal(response.status, 201);
	assert.equal(DB.sqlite.prepare("SELECT COUNT(*) AS n FROM wishlist_items").get().n, 1); // sync assertions
});
```

Cover: validation (400s), non-member 403, non-admin 403 where relevant, unknown party 404, limits, and
that other parties' data is never visible. `DB.prepare(sql).bind(...).first()/all()/run()`, `DB.batch([...])`
(atomic) and `DB.sqlite` (raw `node:sqlite`) are available.

### 4. Client tab

Create `src/react-app/wishlist/` with `WishlistTab.tsx`, optional `WishlistOverviewCard.tsx` and `wishlist.css`.

```tsx
import { useEffect, useState } from "react";
import { errorMessage } from "../lib/api";
import { useCurrentMember, usePartyContext } from "../party/party-context";
import "./wishlist.css";

export function WishlistTab() {
	const { partyId, api, isAdmin } = usePartyContext(); // party, members, me, isAdmin, api, refresh, tabHref
	const me = useCurrentMember(); // tabs only render after joining
	const [items, setItems] = useState<{ id: string; title: string }[]>([]);
	const [error, setError] = useState("");

	useEffect(() => {
		api<{ items: { id: string; title: string }[] }>(`/api/parties/${partyId}/wishlist`)
			.then((data) => setItems(data.items))
			.catch((caught) => setError(errorMessage(caught, "Could not load the wishlist.")));
	}, [api, partyId]);

	const add = (title: string) => api(`/api/parties/${partyId}/wishlist`, { method: "POST", json: { title } });
	// …render with shared classes: <section className="card">, <button className="btn btn-primary">, etc.
}
```

`api(path, init)` attaches `X-Browser-Id` and `X-Party-Admin` (the session cookie goes automatically), encodes `json`, and throws
`ApiRequestError` (`.message` = server `{ error }`, `.status`). Call `refresh()` after changing anything
shown in the party header/overview (party details, members).

Register it in `src/react-app/party/tabs.tsx` — one import and one entry:

```tsx
import { WishlistOverviewCard } from "../wishlist/WishlistOverviewCard";
import { WishlistTab } from "../wishlist/WishlistTab";
// …
{ id: "wishlist", label: "Wishlist", icon: "🎁", component: WishlistTab, overviewCard: WishlistOverviewCard },
```

The tab gets the URL `/p/:id/wishlist`. The Overview renders `overviewCard` inside a card that already has
the icon, label and an "Open" link — render only a compact body (a `.stat-row`, a short list, or an
empty-state line with a call to action using `tabHref("wishlist")`). Keep it to one small fetch.

### 5. CSS conventions

- Tokens live in `src/react-app/index.css`. Use semantic tokens (`--color-surface`, `--color-text-muted`,
  `--color-primary`, `--color-festive`, `--space-4`, `--radius-lg`, `--shadow-sm`, `--font-display` …),
  never raw hex, so dark mode works for free.
- Reuse shared classes from `src/react-app/styles/components.css` first: `.card`, `.card-header`,
  `.card-lead`, `.btn` + `.btn-primary|secondary|ghost|festive|danger` (+ `.btn-sm|lg|block`), `.field`,
  `.input`, `.input-affix`, `.field-hint`, `.field-error`, `.pill` (+ `-festive|-gold|-primary`),
  `.stat-row/.stat/.stat-value/.stat-label`, `.avatar`, `.alert` (+ `-error|-info|-success`),
  `.empty-state`, `.tab-panel`, `.stack`, `.cluster`, `.form-grid`, `.section-title`, `.eyebrow`.
- Feature CSS goes next to the feature (`wishlist/wishlist.css`, imported by the component) and every
  selector is prefixed with the feature name (`.wishlist-…`). All CSS ends up in one bundle, so an
  unprefixed rule leaks into every page.
- Mobile first: everything must work at 360px wide with no horizontal scroll. Buttons/targets ≥ 36px
  (44px preferred).
- Accessibility: every control has a `<label>`; async status/errors go in `role="status"`/`role="alert"`
  (`aria-live`); keep visible focus (the global `:focus-visible` ring); decorative emoji get `aria-hidden`.

### 6. Checklist before handing over

- [ ] `npm test`, `npm run lint` (0 errors) and `npm run build` pass
- [ ] Migration applies locally; no existing migration edited
- [ ] New route module mounted with one line; error bodies are `{ error }`; reads are `no-store`
- [ ] Tab registered with one entry; overview card is compact
- [ ] Works at 360px and in dark mode
