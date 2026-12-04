/**
 * Venue listing billing (Stripe): DTO shapes shared by the Worker (src/worker/routes/billing.ts,
 * lib/billing.ts) and the client (src/react-app/business/). The price lives in venue-profile.ts
 * (LISTING_PRICE_PENCE_PER_MONTH).
 */

/** Stripe subscription statuses we store (anything else is stored as "incomplete": no listing). */
export const SUBSCRIPTION_STATUSES = ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/** Statuses of a subscription that has finished: a venue with only these can start a new listing. */
export const ENDED_SUBSCRIPTION_STATUSES: readonly SubscriptionStatus[] = ["canceled", "incomplete_expired"];

/** A venue's current (not ended) listing subscription, as its managers see it. */
export interface VenueSubscriptionDto {
	venueId: string;
	/** The venue's name; null when the venue no longer exists. */
	venueName: string | null;
	status: SubscriptionStatus;
	/** Ms; end of the current billing period. */
	currentPeriodEnd: number | null;
	cancelAtPeriodEnd: boolean;
	/** True when the signed-in account pays for it (and so can manage it in the billing portal). */
	paidByYou: boolean;
	/** False when the payer no longer manages the venue (a previous manager still paying). */
	paidByCurrentManager: boolean;
	/** Set when Christmas Do set it to end: the venue was comped (listed free) or not approved. */
	endingReason: "comped" | "rejected" | null;
}

/** Why we ended a subscription (site admins). */
export type SubscriptionEndedReason = "duplicate" | "payer_gone" | "comped" | "rejected";
export type RefundStatus = "refunded" | "not_needed" | "failed";

/** POST /api/billing/checkouts/sync */
export type CheckoutSyncStatus = "complete" | "duplicate" | "cancelled" | "pending" | "open" | "expired";

/** GET /api/billing */
export interface BillingOverviewDto {
	/** False until the Stripe secrets are set: show "coming soon" (comped listings still work). */
	configured: boolean;
	/** Stripe test mode: no real money moves (card 4242 4242 4242 4242). */
	testMode: boolean;
	/**
	 * Test mode only: whether test payments make listings live. False in production on test keys (a test
	 * payment is recorded but the listing goes live only once real payments are switched on).
	 */
	testListingsLive: boolean;
	pricePencePerMonth: number;
	/** The account has a Stripe customer in this mode, so "Manage billing" can open the portal. */
	hasBillingAccount: boolean;
	/** Current subscriptions of venues the account manages, and of any venue it pays for. */
	subscriptions: VenueSubscriptionDto[];
}

/** The venue's current subscription (else its latest), for site admins (GET /api/admin/venues). */
export interface AdminVenueBillingDto {
	/** Why we ended it, and whether its payment was refunded. */
	endedReason: SubscriptionEndedReason | null;
	refundStatus: RefundStatus | null;
	/** Duplicate subscriptions we cancelled for this venue (each refunded unless refundStatus says otherwise). */
	duplicates: number;
	status: SubscriptionStatus;
	currentPeriodEnd: number | null;
	cancelAtPeriodEnd: boolean;
	testMode: boolean;
	/** The paying account's email (admins only); null when that account was deleted. */
	payerEmail: string | null;
	/** False when the payer no longer manages the venue (the listing continues until they cancel). */
	payerManagesVenue: boolean;
}
