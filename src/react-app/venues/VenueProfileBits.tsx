/**
 * Venue business profile on a search result card: the "Verified venue" badge and profile details
 * (present only while the venue's listing is live — src/worker/lib/venues.ts), and the small
 * "Is this your venue?" claim link for unverified map venues.
 */
import { isGeoapifyPlaceId, isVenueSourceKey } from "../../shared/venue-key.ts";
import { formatPricePerHead, profileCapacity } from "../../shared/venue-profile.ts";
import { claimVenueHref } from "../business/venue-labels";
import { Link } from "../components/Link";
import type { Venue } from "./types";
import "./venue-profile.css";

export function VenueProfileDetails({ venue }: { venue: Venue }) {
	if (venue.verified !== true) return null;
	const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
	const seated = count(venue.capacitySeated);
	const standing = count(venue.capacityStanding);
	const capacity = [seated ? `${seated} seated` : "", standing ? `${standing} standing` : ""].filter(Boolean).join(" · ");
	const description = typeof venue.description === "string" ? venue.description : "";
	const price = formatPricePerHead(venue.pricePerHead);
	return (
		<div className="venue-profile">
			<span className="pill pill-primary venue-profile-badge"><span aria-hidden="true">✓ </span>Verified venue</span>
			{description && <p className="venue-profile-description">{description}</p>}
			{(capacity || price || venue.privateHire === true) && (
				<ul className="venue-profile-facts">
					{capacity && <li>Capacity: {capacity}</li>}
					{price && <li>{price}</li>}
					{venue.privateHire === true && <li>Private hire available</li>}
				</ul>
			)}
		</div>
	);
}

/** A verified venue's largest stated capacity as text (for the card's capacity line), or undefined. */
// eslint-disable-next-line react-refresh/only-export-components
export function profileListedCapacity(venue: Venue): string | undefined {
	return venue.verified ? profileCapacity(venue)?.toString() : undefined;
}

export function ClaimVenueLink({ venue }: { venue: Venue }) {
	if (venue.verified || !isVenueSourceKey(venue.sourceKey) || !isGeoapifyPlaceId(venue.id) || !venue.tags.name) return null;
	return (
		<p className="venue-profile-claim">
			<Link to={claimVenueHref({ sourceKey: venue.sourceKey, placeId: venue.id, name: venue.tags.name })}>Is this your venue?</Link>
		</p>
	);
}
