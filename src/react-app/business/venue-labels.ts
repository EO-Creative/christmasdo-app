import type { VenueClaimStatus, VenueStatus } from "../../shared/venue-profile.ts";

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
