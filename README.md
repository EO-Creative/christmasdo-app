# Christmas Do

[christmasdo.app](https://christmasdo.app) is a planner for office Christmas parties. An organiser creates a **party** in under a minute (just an email sign-in link, no password), shares one invite link, and the team plans it together: the date and countdown, the area and budget, who's coming, and a shared venue shortlist everyone votes on. Each part of the plan is a tab of the party; the venue finder is one of them and is also available on its own.

## Parties

- **Create**: from the landing page, enter a party name and your name, plus an optional date, area (with town/city suggestions) and budget per head. Signed out, the details are saved on this device while you confirm your email; opening the sign-in link brings you back and creates the party with one tap. You become the organiser and the first member.
- **Invite**: the invite link is `https://christmasdo.app/p/<partyId>`. Anyone with it can view the party, join with a display name ("What should we call you?"), add venues and vote. Copy it or use your device's share sheet from the Overview tab.
- **Overview**: the plan (date with a live countdown, start time, area, budget per head, notes), the invite link, who's in, and an "at a glance" card for each feature tab.
- **Organiser controls**: only the organiser can edit details, remove people and delete the party (Overview → Danger zone, with typed confirmation); members can always leave. Organiser rights come from the organiser's **account**, so they work on any device the organiser signs in on. Parties created before accounts still use their private **organiser link** (`/p/<partyId>#admin=<token>`, only its SHA-256 is stored) until the organiser uses "Secure this party with your account" on the Overview, which ties the party to their account and makes the old link stop working. Securing is first come, first served among people holding that organiser link, and can't be undone from the app.
- **Identity**: guests don't need an account: membership uses a random browser identifier in local storage. Optionally a guest can add their email ("Use this party on your other devices") and open the link **on the same device**; after confirming "Yes, that's me", every device they sign in on is the same member. A signed-in visitor who joins is linked straight away; someone who joined before signing in uses "Link to my account". Signing out makes that device forget account-linked parties until you sign in again (the join screen then suggests signing in, and joining with the name of someone who has an account asks them to sign in). If you're signed in as one person but this browser joined as another, the party page asks which you are before showing anything; a browser place with no account offers "Link <name> to your account?". Emails are never shown to other people in the party, and only the organiser sees who has an account.
- **Venues tab**: the venue finder described below, pre-filled with the party's area and headcount. A search saved from the tab becomes the party's shared shortlist, so everyone in the party sees the same shortlist and votes. Starting a new search replaces it (you're asked to confirm), and others are offered the newer shortlist.
- Parties hold up to 200 members. Party data is stored in D1 and does not currently expire.
- Recently viewed parties are remembered in this browser's local storage and listed on the landing page.

## Accounts and sign-in

- **Passwordless**: `POST /api/auth/magic-link` emails a single-use link (`/auth/verify#token=…`, the token in the fragment) that expires after 15 minutes. The page strips the token from the address bar, previews it read-only (`POST /api/auth/verify/preview`) and asks "Sign in as m•••@example.com?"; only that click calls `POST /api/auth/verify`. So mail scanners (even ones that run JavaScript) can't use links up, and a forwarded link shows whose account it is. The answer to a link request is the same whether or not an account exists; accounts are created on first sign-in.
- **Linking a party place**: a link requested from "Use this party on your other devices" can link that place only when it is opened in the browser that asked for it (a 20-minute `__Host-cd_login` nonce cookie) or that already is that member, that browser still holds the place, and the person chooses "Yes, that's me". Otherwise it is a plain sign-in. Unlinking, re-opening or removing a guest cancels pending links for that place.
- **Required for organisers, optional for guests**: creating a party needs a signed-in account; joining never does.
- **Sessions**: an `__Host-cd_session` cookie (HttpOnly, Secure, SameSite=Lax) valid for 30 days, extended at most once a day while used. Links and sessions store only SHA-256 hashes of their tokens. `/account` shows your parties, lets you set a display name, sign out (here or everywhere) and delete the account (only once you organise no parties; memberships stay but are no longer linked).
- **Limits and safety**: per hour at most 5 links per mailbox from one network, 20 per mailbox from anywhere (30 per day), 20 per client address and 60 per network (IPv4 /24, IPv6 /64). `+tags` and Gmail dots count as the same mailbox, so one network can't lock someone out of their own inbox and addresses can't be varied to dodge limits. There is deliberately no global cap (a few networks could block every sign-in); above 300 links an hour a warning is logged, and Cloudflare's daily sending quota bounds cost. Only hashes are stored. Party and member names appear in an email only for a verified "your own place" request. State-changing API requests must be JSON and are refused from another website (`Origin` / `Sec-Fetch-Site`).
- **Email**: sent with [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) through the Worker `send_email` binding `EMAIL`, from `hello@christmasdo.app` (`src/worker/lib/mailer.ts`; swapping provider changes only that file). Links in emails always point at `https://christmasdo.app` (or the local dev origin).

## For venues (business profiles)

- **Claim or create**: a venue signs in with the same magic-link account, then chooses “Is this your venue?” on its search result (`/business/claim`) or adds a venue that isn’t in map data (`/business/venues/new`). The claimant becomes the owner at once when the account’s email is at the venue website’s registrable domain (Public Suffix List; the website is read fresh from Geoapify Place Details, never from the client) and no other venue shares that domain; free webmail and shared website platforms never match. Other claims wait for a site admin. One owner per venue.
- **First publish review**: a site admin approves every venue once before its profile can show in search. Changing a published venue’s name or website sends it back for review; other edits go live straight away and are flagged for admins.
- **Profiles**: description (≤ 600 characters), seated/standing capacity, price per head range, private hire, website and phone (`/business/venues/:id`). Profile data appears on search results (with a “Verified venue” badge) only while the venue is **published and its listing is active or comped**; listing costs £10 per venue per month, paid by card through Stripe (see [Billing](#billing-venue-listings-stripe)).
- **Site admins** (`/business/admin`): review claims and new venues, comp listings (free), and grant or revoke the `site_admin` role. Only site admins see claimant and owner emails. Role changes are recorded in `role_audit`; the last admin can’t be removed or delete their account.
- **Making the first site admin** (one-off, run it yourself; no code path ever grants the role). Sign in to christmasdo.app once with your address, then:

  ```bash
  npx wrangler d1 execute christmasdo-db --remote --command "INSERT INTO user_roles (user_id, role, created_at) SELECT id, 'site_admin', unixepoch() * 1000 FROM users WHERE email = lower('you@example.com')"
  ```

  Replace `you@example.com` with your own address. Further admins are added from `/business/admin`.
- Photos are not supported yet.

## Billing (venue listings, Stripe)

A venue manager presses **Start listing — £10/month** on the venue's listing card and pays on Stripe Checkout (one subscription per venue, renewing monthly). **Manage billing** opens the Stripe customer portal (change card, cancel, invoices). A venue still in review can start paying; its profile shows in search once a site admin approves it. Paying never publishes a venue, and comped listings need no billing. Deleting an account cancels the listings it pays for straight away (no refund for the rest of the month) and deletes its Stripe customer. Until both Stripe secrets are set, the listing card says online payment is coming soon and the billing API answers 503.

- **Renewals**: a listing stays live to the end of the paid month plus 3 days' grace while Stripe retries a failed renewal; once Stripe marks it unpaid or cancelled, it stops at the end of the last paid period.
- **One subscription per venue**: if a second one is ever paid for the same venue (e.g. two checkouts racing), it is cancelled at once and its payment refunded; site admins see it flagged on `/business/admin` (a failed refund is shown in capitals — refund it in the Stripe dashboard).
- **Comping or rejecting a paying venue** asks the site admin to confirm (naming the payer) and then stops the subscription renewing: it ends at the close of the paid period, with no refund. The payer sees why on `/business`.
- **Test keys never give free listings**: while `STRIPE_SECRET_KEY` is a test key, test payments are recorded but do **not** make a venue public (the venue page says "Test payment received — listings go live once real payments are switched on"). Only for local development or a demo, set `BILLING_TEST_LISTINGS_LIVE=true` (in `.dev.vars`) to let test payments list venues. Never set it in production.

Nothing has to be created by hand in Stripe besides the webhook and the portal settings: the £10/month Price (and its product, "Christmas Do venue listing") is created on the first checkout and found again by its lookup key `venue_listing_monthly_gbp_1000`. Changing `LISTING_PRICE_PENCE_PER_MONTH` creates a new Price for new subscriptions; existing ones keep the old price until you move them in the Stripe dashboard. Prices are a flat £10 with no VAT line; Stripe Tax (which has its own fees) is a later decision.

### Owner setup (test mode first)

1. Create a Stripe account at [stripe.com](https://dashboard.stripe.com/register). You can use test mode straight away, before activating payments.
2. In the dashboard, make sure **Test mode** is on, then **Developers → API keys**: copy the **Secret key** (`sk_test_…`).
3. **Settings → Billing → Customer portal**: allow customers to update payment methods, view invoices and cancel subscriptions; set cancellations to **At the end of the billing period** (the app tells venues their listing runs to the end of the month they've paid for), then **Save**. Checkout works without this, but "Manage billing" answers "isn't set up yet" until it's saved.
4. **Developers → Webhooks → Add endpoint**: endpoint URL `https://christmasdo.app/api/stripe/webhook`, and select these events:
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.expired`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`, `invoice.payment_failed`.
   Any API version works (both subscription period shapes are read). Copy the endpoint's **Signing secret** (`whsec_…`).
5. Apply the billing migration to the remote database **before** pushing the code (see [Deploy](#deploy)): `npx wrangler d1 migrations apply christmasdo-db --remote`.
6. Set both secrets on the Worker (each command prompts for the value):

   ```bash
   npx wrangler secret put STRIPE_SECRET_KEY       # sk_test_…
   npx wrangler secret put STRIPE_WEBHOOK_SECRET   # whsec_…
   ```

7. Try it: sign in at `/business`, open a venue you manage, press **Start listing** and pay with the test card **4242 4242 4242 4242**, any future expiry date, any CVC and any postcode. You return to the venue page with "Test payment received — listings go live once real payments are switched on", and the listing card shows the test subscription (the venue itself stays out of search). In Stripe, **Developers → Webhooks → your endpoint** should show the deliveries answered with 200. A declined card to try: 4000 0000 0000 0002.

Local development: put the same two values in `.dev.vars` (plus `BILLING_TEST_LISTINGS_LIVE=true` to see test listings go live) and forward events with the [Stripe CLI](https://docs.stripe.com/stripe-cli): `stripe listen --forward-to localhost:5173/api/stripe/webhook` (it prints its own `whsec_…` to use locally).

### Going live

1. Activate your Stripe account (business and bank details), then switch the dashboard to **Live mode**.
2. Repeat steps 2–4 in live mode: the live secret key (`sk_live_…`), the customer portal settings, and a new webhook endpoint with the same URL and events (it has its own signing secret).
3. Replace both secrets: `npx wrangler secret put STRIPE_SECRET_KEY` (live key), `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (live endpoint's secret). Test and live records are stored apart: test customers are never reused with live keys, test subscriptions never count towards a live listing and don't block a venue from starting a real one. Nothing needs clearing. (To tidy up anyway: `npx wrangler d1 execute christmasdo-db --remote --command "DELETE FROM venue_subscriptions WHERE livemode = 0; DELETE FROM billing_checkouts WHERE livemode = 0; DELETE FROM billing_customers WHERE livemode = 0"`.)
4. Make sure `BILLING_TEST_LISTINGS_LIVE` is not set on the Worker.

If you ever remove the secrets, checkout and the portal answer 503 again; listings already paid for stay live until their paid period (plus 3 days' grace) ends, and Stripe retries undelivered webhooks for up to 3 days.

## Party tabs

Each tab is a self-contained feature (route module, migration and client folder); see `CLAUDE.md` for how they plug in.

- **💌 Guests**: RSVP yes / maybe / can't make it, plus-ones (up to 3), dietary tags and private notes. The confirmed headcount (yes + plus-ones) becomes the venue finder's default group size. The organiser can add people by name who won't use the app; anyone opening the invite can claim one of those names ("I'm on the list"), and the organiser can unlink a wrong claim. Dietary and accessibility notes are visible only to the organiser and the guest who wrote them; notes the organiser writes are never shown to whoever claims the name. The organiser can export a CSV (formula-injection safe).
- **📅 Dates**: a Doodle-style availability poll. The organiser proposes dates (or quick-adds e.g. every Thursday and Friday in December), everyone answers yes / maybe / no, the best options are ranked (yes = 2, maybe = 1, fewest "no" breaks ties) and flagged when they work for everyone. Locking in a date sets the party date and starts the countdown. Optional deadline.
- **📍 Venues**: the venue finder below, with the party's shared shortlist and votes.
- **🕰️ Itinerary**: a timed run of the night. "Build from the vote" turns the top-voted venue in each category into a plan; items can be added, edited and reordered, with straight-line walking estimates and OpenStreetMap directions between stops. Times after midnight roll over to the next day. Everyone can add the plan to their calendar: `.ics` download, Google Calendar, or a subscribable feed at `/api/parties/<id>/itinerary/calendar.ics`. Itinerary notes are visible to anyone with the party link or the feed.
- **💷 Budget**: a shared kitty in whole pence. Anyone can log an expense paid by any member, split equally or by exact amounts; balances and a minimal set of settle-up transfers are shown, and the payer, payee or organiser can mark a transfer paid (idempotent, so two taps don't double-record). Spend per head is compared with the party's budget per head, and the organiser can keep a planned-vs-actual list. People with expenses or payments can't be removed until they're taken out of them, so nobody's debt silently disappears.
- **🎁 Secret Santa**: opt-in (4+ people), spend limit, exchange date, wishlists, and "keep apart" rules that everyone can see. The server draws a single random chain where possible; each person sees only their own match, behind an unwrap. The organiser sees only how many have opened theirs, never the pairs, and the number of draws is shown to everyone so redraw-shopping is visible. Drawn participants can't be removed until the draw is reset.
- **🏆 Awards & fun**: secret-ballot office awards (with a kind starter pack). Votes are hidden until the organiser reveals; the reveal is final and results are frozen at that moment. "Awards night" presents one award at a time for screen-sharing. The toolkit has cracker jokes, icebreakers, "would you rather" and a "who goes next?" picker.
- **✉️ Invite**: a printable / downloadable invite card with QR code, ready-made Slack/Teams and email messages, and native sharing. Invite links unfurl with the party's name, date and area (never notes) in Slack, Teams, WhatsApp and iMessage. The app is installable as a PWA.

## Venue finder

The venue finder helps an office group shortlist potential venues for a Christmas night out. It works inside a party (Venues tab) or on its own at `/venues`. Describe the evening you have in mind, then set the location, group size, and search radius. The app suggests separate activity, food, and drinks searches; you can adjust the category choices before searching.

Results are split into separate lists for each selected type, each containing up to 20 Geoapify places within the chosen 1, 2, 5, 10, or 20 km radius. This allows a popular category to have its own results rather than crowding out the others. Geoapify does not provide dependable customer ratings for these listings, so each list is ordered by listed capacity suitability and then distance; no rating is fabricated. Food searches focus on restaurants rather than cafés and food courts; obvious café and fast-food brands or classifications are filtered. Listings with a numeric capacity below the submitted group size are omitted. These are practical heuristics, not a group-booking guarantee.

Location suggestions focus on towns and cities. Manually entered exact locality names prefer the locality centre; a full address can still be entered and searched without choosing a suggestion. The default 5 km radius starts around that centre, but results are capped and depend on provider coverage, rather than representing all places in the city.

Each completed search is saved as a snapshot. Standalone searches get a shareable URL (`/venues?share=<id>`; older `/?share=<id>` links still open the same view); inside a party the search becomes the party's shortlist instead. The shared shortlist and its category-by-category votes appear before the search form on a shared link. Anyone with the link can add/remove venues from the shared shortlist and vote; each browser identity can select one shortlisted venue per selected category, and can change that choice. Changes refresh automatically about every 30 seconds, or can be refreshed manually. Venues newly shortlisted from the map are added to the snapshot; otherwise the snapshot does not change when a provider's listings change.

Address, phone, website, capacity and price information may be missing, incomplete, or out of date. Listed prices are source tags, not quotes or verified group prices; unknown values are shown as such. Confirm details and availability with venues directly. Place lookup is powered by [Geoapify](https://www.geoapify.com/); map links and the optional interactive map use [OpenStreetMap](https://www.openstreetmap.org/copyright).

## Conversational search

The app sends a non-empty description to Cloudflare Workers AI's `@cf/cloudflare/clef-flash` decision model to suggest structured filters; it does not use AI to rank or invent venues. The model never writes text: it scores a fixed list of 30 yes/no questions (for example "Does the group want to eat together?" or "Is ten-pin bowling wanted?") and the Worker turns confident scores into allowlisted venue types, activity categories and cuisines. Use **Interpret description** to review suggestions before searching, or search directly. Change the category checkboxes or edit the description to correct specific filters. If AI is unavailable, the UI says that limited phrase matching was used instead. The saved filters are reused for map moves and shared searches, with no additional inference calls.

Phrase matches are kept unless the model clearly disagrees (for example "nobody drinks"), and drinks mentioned only as an optional later plan are not suggested. Scores are probabilistic and vary slightly between runs, so unusual wording or activities without a supported category (for example go-karting) can be misread; check the interpretation shown under the description. Flight Club-style social-game searches use nearby bowling, mini-golf, and arcade alternatives and bars whose listing explicitly indicates games; similarity and actual games need checking. The fallback recognizes only a limited set of phrases and references.

Some preferences cannot be reliably checked in the available map data. Indoor status, specific beer/wine menus and budget fit are not verified; confirm details with venues. Prompts are limited to 500 characters, sent to Cloudflare for inference and saved in the shareable snapshot; do not include personal or confidential details.

## Requirements

- Node.js 22.13 or newer (the test command uses Node's built-in TypeScript stripping and `node:sqlite`).
- A free [Geoapify account and API key](https://myprojects.geoapify.com/) are required.
- Cloudflare D1 is used to persist parties, members, shareable search snapshots and votes. Local development uses Wrangler's local D1 database; deployment uses the configured remote D1 database.
- The native Workers AI binding requires no separate AI key. Local inference uses Cloudflare's remote service, requiring Wrangler authentication and network access, and consumes account quota; without it the app falls back to phrase matching.

## Run locally

Install dependencies and start the development server:

```bash
npm install
cp .dev.vars.example .dev.vars
# Add your Geoapify key to .dev.vars
npx wrangler d1 migrations apply christmasdo-db --local
npm run dev
```

Open the local URL printed by Vite (normally [http://localhost:5173](http://localhost:5173)).
Sign-in emails are not sent locally: Wrangler simulates the `EMAIL` binding and prints the message in the dev server output with the path of a `.txt`/`.html` copy under `.wrangler/tmp/email/`; open the `/auth/verify#token=…` link from there. The `__Host-` cookies are `Secure`: Chrome and Firefox accept them on `http://localhost`, but Safari does not, so test sign-in locally in Chrome or Firefox.
The `.dev.vars` file is ignored by Git and keeps the key on the server side; do not put it in React code or commit it.
The Cloudflare Vite plugin also copies local variables to `dist/christmasdo_app/.dev.vars` for preview. Keep that ignored build directory private and never publish or upload it as a generic artifact.
The configured database ID uses a separate local database from the previous placeholder ID. Old local-only snapshots are not migrated automatically.

## Verify and build

```bash
npm test
npm run lint
npm run build
```

Worker tests for parties use an in-memory D1-compatible database built on `node:sqlite` with every migration applied (`src/worker/test-support/sqlite-d1.mjs`). See `CLAUDE.md` for the architecture and how to add a party feature.

## Data services and usage

- Location autocomplete and forward geocoding use Geoapify's [Geocoding API](https://apidocs.geoapify.com/docs/geocoding/address-autocomplete/); nearby venue search uses its [Places API](https://apidocs.geoapify.com/docs/places/).
- The current Geoapify Free plan includes 3,000 shared credits per day and does not require a credit card. Autocomplete and geocoding each use 1 credit per request; each selected category gets an independent Places request for up to 100 nearby candidates (up to 5 credits per request, or 15 for all three categories) so filtering one type cannot hide another. Autocomplete waits until at least three characters have been typed and debounces requests.
- Conversational activity and cuisine matches narrow the corresponding independent Places request to supported Geoapify categories (for example, sports centres/halls or Lebanese restaurants). Social-game searches use the supported bowling, mini-golf, and arcade categories and may add one bounded bar/pub request (up to 5 additional credits) to find listings with explicit game evidence; if Drinks is already selected, its request is reused. Generic searches still use the broad category list; indoor status, specific games, beverage menus, and prices are not verified.
- Geoapify's credit allowances and prices can change. Review the [current pricing](https://www.geoapify.com/pricing/) and usage in your Geoapify account; no Google Maps service is used.
- Workers AI includes 10,000 shared Neurons/day per account; paid-plan usage beyond that is billed. Clef Flash is billed on input only ($0.038 per million tokens when last checked); one interpretation measured about 3,000 input tokens, roughly $0.0001 or 10 Neurons. As a safeguard this app allows at most 100 AI attempts per UTC day (including failures) and falls back when the counter or AI is unavailable. This is a request limit, **not** a guaranteed spending cap: token usage varies and other applications share the account allowance. Monitor usage, configure account limits as appropriate, and check [Cloudflare pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/).
- Search results default to lists and can be switched to an interactive map. Activity, Food, and Drink markers have distinct colors; the persistent panel shows venues currently in view. Dragging the map refreshes nearby results around its centre after a short pause. It uses the chosen radius and snaps moved centres to a 0.005-degree grid to improve cache reuse; each distinct uncached area can consume Geoapify credits. Results are capped, not an exhaustive city-centre inventory; move the map or adjust the radius to explore.
- Venue searches are cached in D1 for 12 hours by actual query centre, radius, group size, categories and filters, with bounded storage and automatic expiry. Failed lookups are not cached; a database cache failure falls back to the provider. Map movement never triggers AI. Geocoding and autocomplete are not cached by this mechanism.
- In the shared shortlist, select two venues for the straight-line distance between them and a rough walking time. The time is an estimate from that distance (about 30% added for streets, at roughly 5 km/h), not a routed journey; actual walks may be longer.
- Interactive map tiles are requested from OpenStreetMap's public tile service only when Map view is opened. Attribution is shown on the map; tiles are a third-party service with its own usage policy and availability limits, and are not covered by Geoapify's free credits. Avoid bulk tile downloads or prefetching; list view remains available if map tiles cannot load.
- Overpass is an API for querying OpenStreetMap database objects; it is not itself a map display provider. The earlier implementation relied on a public shared Overpass server, which was returning overload errors. This app now uses Geoapify for location and venue search, while map links still open OpenStreetMap.
- The Worker reads `GEOAPIFY_API_KEY` from `.dev.vars` during local development. For deployment, configure it as a Worker secret with `npx wrangler secret put GEOAPIFY_API_KEY`; never expose the key in client-side code or commit a real key.
- The search radius is selected from 1, 2, 5, 10, or 20 km. Place coverage, category labels, and capacity details depend on available map data; café/fast-food and brand-name checks are deliberately conservative and can still miss a poor fit or filter an unusual match. Temporary provider failures are shown as errors rather than empty results.

## Shared searches and voting

- Search snapshots, shortlist membership, and category-specific votes are stored in D1. Share links are opaque random IDs; anyone who has a link can view and edit that search's shortlist.
- Voting uses a random browser identifier stored in local storage, not sign-in or verified identity. Ordinary page refreshes keep that ID, and the server enforces one selected venue per category for each supplied ID; however, a determined user can clear/change browser storage, use another browser/device, or call the API with another ID. This is a lightweight poll, not fraud-proof or identity-verified voting.
- Existing votes are migrated to their matching categories. If an old browser had voted for multiple venues in one category, the migration retains the newest vote (with a deterministic venue-ID tie-break) for that category.
- Search links do not currently expire automatically. They remain in D1 until records are manually removed, and each new search creates a separate snapshot.
- `wrangler.json` binds `DB` to the `christmasdo-db` database in the EO Creative Cloudflare account. Apply migrations with `npx wrangler d1 migrations apply christmasdo-db --remote` before deploying schema changes; remote operations require Cloudflare authentication. For another account, create a database there and replace `database_id` with its ID.

## Deploy

Pushes to `main` are built and deployed automatically by Cloudflare Workers Builds (about 90 seconds after the push). The build does **not** apply D1 migrations, so apply any new migration to the remote database *before* pushing the code that needs it:

```bash
npx wrangler d1 migrations apply christmasdo-db --remote   # before pushing schema-dependent code
git push origin main                                       # Workers Builds deploys it
```

Migrations must stay additive and backward compatible with the currently deployed code for that window (`0013_auth.sql` adds tables and nullable columns only).

Sign-in email needs no secrets: it uses the `send_email` binding in `wrangler.json` (Workers Paid; `christmasdo.app` is onboarded to Cloudflare Email Service with SPF/DKIM/DMARC, and `hello@christmasdo.app` is the allowed sender). If sending fails for reasons other than the recipient, the API answers 503 with a friendly message and logs only the error code.

Rolling back past 0013: code from before accounts can still run legacy parties, but it can't administer parties created with an account (they have no usable admin token), so roll forward rather than back once people have created parties. A manual `npm run build && npm run deploy` also works, but a Workers Builds deploy of an earlier push can land afterwards and replace it, so prefer pushing. The configured custom domain is `christmasdo.app`; update the route when deploying to another domain. Set the Geoapify secret once with `npx wrangler secret put GEOAPIFY_API_KEY`.
