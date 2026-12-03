/**
 * The venue's listing (what makes its profile public in search). PLACEHOLDER for billing: today it only
 * shows the state the server reports (`venue.listing`, decided by lib/venues.ts isVenueLive). The billing
 * work adds the "Start listing" / "Manage billing" actions here; keep the status display.
 */
import { LISTING_PRICE_PENCE_PER_MONTH, type ManagedVenueDto } from "../../shared/venue-profile.ts";
import { formatLongDate, formatMoney, toIsoDate } from "../lib/format";
import { useNow } from "../lib/hooks";

export function ListingStatusCard({ venue }: { venue: ManagedVenueDto }) {
	const { listing } = venue;
	const now = useNow();
	const price = `${formatMoney(LISTING_PRICE_PENCE_PER_MONTH)} per month`;
	let state: string;
	let detail: string;
	if (listing.status === "comped") {
		state = "Free listing";
		detail = "Christmas Do is listing this venue at no charge.";
	} else if (listing.status === "active" && listing.activeUntil && listing.activeUntil > now.getTime()) {
		state = "Listed";
		detail = `Paid up to ${formatLongDate(toIsoDate(new Date(listing.activeUntil)))}.`;
	} else {
		state = "Not listed";
		detail = `Listing costs ${price}. Online payment is coming soon.`;
	}
	const waiting = venue.status !== "published";
	return (
		<section className="business-listing" aria-label="Listing">
			<div className="business-listing-head">
				<span className="business-listing-label">Listing</span>
				<span className={listing.live ? "pill pill-primary" : "pill"}>{state}</span>
			</div>
			<p className="business-listing-detail">{detail}</p>
			<p className="business-listing-detail">
				{listing.live
					? "Your profile shows in search results with a “Verified venue” badge."
					: waiting
						? "Your profile will show in search once our team has reviewed the venue and it’s listed."
						: "Your profile is saved but hidden from search until the venue is listed."}
			</p>
		</section>
	);
}
