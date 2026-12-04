import type { SubscriptionStatus } from "../../shared/venue-billing.ts";
import type { VenueClaimMethod, VenueClaimStatus, VenueReviewReason, VenueStatus } from "../../shared/venue-profile.ts";

/** Why a venue is in the admin review queue. */
export const reviewReasonLabel: Record<VenueReviewReason, string> = {
	new_venue: "New venue (not in map data)",
	domain_match: "Owner verified by email domain; first publish review",
	changed: "Name or website changed",
	resubmitted: "Resubmitted after rejection",
	orphaned: "Owner deleted their account",
	new_owner: "New owner on a published venue",
};

export const claimMethodLabel: Record<VenueClaimMethod, string> = {
	email_domain: "Email domain matched",
	manual: "Manual check needed",
	admin_assigned: "Assigned by a site admin",
};

export const venueStatusLabel: Record<VenueStatus, string> = {
	draft: "Not yet claimed",
	pending_review: "Waiting for review",
	published: "Approved",
	rejected: "Not approved",
};

export const claimStatusLabel: Record<VenueClaimStatus, string> = {
	pending: "Waiting for review",
	approved: "Approved",
	rejected: "Not approved",
};

/** Stripe subscription statuses in plain words (site admin view). */
export const subscriptionStatusLabel: Record<SubscriptionStatus, string> = {
	incomplete: "payment not finished",
	incomplete_expired: "payment abandoned",
	trialing: "trial",
	active: "active",
	past_due: "payment failing",
	canceled: "cancelled",
	unpaid: "unpaid",
	paused: "paused",
};

export function venueStatusPillClass(status: VenueStatus): string {
	if (status === "published") return "pill pill-primary";
	if (status === "rejected") return "pill pill-festive";
	return "pill pill-gold";
}

/** The claim link on a venue search result. */
export function claimVenueHref(venue: { sourceKey: string; placeId: string; name: string }): string {
	const params = new URLSearchParams({ sourceKey: venue.sourceKey, placeId: venue.placeId, name: venue.name.slice(0, 120) });
	return `/business/claim?${params}`;
}

export const venueEditorHref =(venueId: string) => `/business/venues/${encodeURIComponent(venueId)}`;
