/**
 * The venue's listing (what makes its profile public in search) and its billing actions. Liveness comes
 * from the server (`venue.listing`, decided by lib/venues.ts isVenueLive); the subscription details from
 * GET /api/billing (`billing`, undefined while loading). "Start listing" redirects to Stripe Checkout,
 * "Manage billing" to the Stripe Billing Portal.
 */
import { useState } from "react";
import type { BillingOverviewDto, VenueSubscriptionDto } from "../../shared/venue-billing.ts";
import { LISTING_PRICE_PENCE_PER_MONTH, type ManagedVenueDto } from "../../shared/venue-profile.ts";
import { errorMessage } from "../lib/api";
import { formatLongDate, formatMoney, toIsoDate } from "../lib/format";
import { useNow } from "../lib/hooks";
import { openBillingPortal, startListingCheckout } from "./business-api";

const longDate = (epochMs: number) => formatLongDate(toIsoDate(new Date(epochMs)));

function describe(venue: ManagedVenueDto, subscription: VenueSubscriptionDto | undefined, now: number, billing: BillingOverviewDto | undefined, price: string) {
	const { listing } = venue;
	const billingReady = billing?.configured === true;
	if (listing.status === "comped") return { state: "Free listing", tone: "pill pill-primary", detail: "Christmas Do is listing this venue at no charge." };
	if (subscription) {
		const end = subscription.currentPeriodEnd;
		if (billing?.testMode && !billing.testListingsLive && !["incomplete", "paused"].includes(subscription.status)) {
			return { state: "Test payment received", tone: "pill pill-gold", detail: "Listings go live once real payments are switched on." };
		}
		switch (subscription.status) {
			case "active":
			case "trialing":
				return subscription.cancelAtPeriodEnd
					? {
						state: end ? `Cancels on ${longDate(end)}` : "Cancelling",
						tone: "pill pill-gold",
						// Christmas Do ended it (comp / rejection): never invite turning renewal back on.
						detail: subscription.endingReason === "rejected"
							? "This venue wasn’t approved, so the listing won’t renew. You won’t be charged again."
							: subscription.endingReason === "comped"
								? "Christmas Do now lists this venue for free, so the listing won’t renew. You won’t be charged again."
								: "Your listing ends then. You can turn renewal back on in Manage billing.",
					}
					: { state: "Listed", tone: "pill pill-primary", detail: end ? `${price}, renews on ${longDate(end)}.` : `${price}.` };
			case "past_due":
			case "unpaid":
				return {
					state: "Payment problem",
					tone: "pill pill-festive",
					detail: `Your last payment didn’t go through. Update your card in Manage billing to keep the listing${listing.activeUntil && listing.activeUntil > now ? ` (it stays up until ${longDate(listing.activeUntil)})` : ""}.`,
				};
			case "incomplete":
				return { state: "Payment pending", tone: "pill pill-gold", detail: "We’re waiting for your payment to finish." };
			case "paused":
				return { state: "Paused", tone: "pill", detail: "Your listing is paused. Resume it in Manage billing." };
			default:
				break;
		}
	}
	if (listing.status === "active" && listing.activeUntil && listing.activeUntil > now) {
		return { state: "Listed", tone: "pill pill-primary", detail: `Paid up to ${longDate(listing.activeUntil)}.` };
	}
	return {
		state: "Not listed",
		tone: "pill",
		detail: billingReady ? `Listing costs ${price}. Cancel any time.` : `Listing costs ${price}. Online payment is coming soon.`,
	};
}

export function ListingStatusCard({ venue, billing }: { venue: ManagedVenueDto; billing?: BillingOverviewDto }) {
	const now = useNow().getTime();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const price = `${formatMoney(LISTING_PRICE_PENCE_PER_MONTH)} per month`;
	const subscription = billing?.subscriptions.find((item) => item.venueId === venue.id);
	const configured = billing?.configured === true;
	const { state, tone, detail } = describe(venue, subscription, now, billing, price);
	const waiting = venue.status !== "published";
	const canStart = configured && !subscription && venue.listing.status !== "comped" && venue.status !== "rejected" &&
		!(venue.listing.status === "active" && venue.listing.activeUntil && venue.listing.activeUntil > now);
	const canManage = configured && subscription?.paidByYou === true;

	const go = async (action: () => Promise<{ url: string }>, fallback: string) => {
		setBusy(true);
		setError("");
		try {
			const { url } = await action();
			window.location.assign(url);
		} catch (caught) {
			setError(errorMessage(caught, fallback));
			setBusy(false);
		}
	};

	return (
		<section className="business-listing" aria-label="Listing">
			<div className="business-listing-head">
				<span className="business-listing-label">Listing</span>
				<span className={tone}>{state}</span>
			</div>
			<p className="business-listing-detail">{detail}</p>
			<p className="business-listing-detail">
				{venue.listing.live
					? "Your profile shows in search results with a “Verified venue” badge."
					: waiting
						? "Your profile will show in search once our team has reviewed the venue and it’s listed."
						: "Your profile is saved but hidden from search until the venue is listed."}
			</p>
			{subscription?.paidByYou && subscription.cancelAtPeriodEnd && subscription.endingReason === "comped" && (
				<p className="business-listing-detail">
					Christmas Do now lists this venue for free, so your subscription won’t renew
					{subscription.currentPeriodEnd ? ` after ${longDate(subscription.currentPeriodEnd)}` : ""}. You won’t be charged again.
				</p>
			)}
			{subscription && !subscription.paidByYou && (
				<p className="business-listing-detail">
					{subscription.paidByCurrentManager
						? "Another manager of this venue pays for this listing; they can change or cancel it."
						: "This venue’s listing is paid by a previous manager; it continues until they cancel. You can start your own listing once it ends."}
				</p>
			)}
			{(canStart || canManage) && (
				<div className="business-listing-actions">
					{canStart && (
						<button type="button" className="btn btn-primary btn-sm" disabled={busy}
							onClick={() => void go(() => startListingCheckout(venue.id), "Could not start the payment. Please try again.")}>
							{busy ? "Opening Stripe…" : `Start listing — ${price.replace(" per month", "/month")}`}
						</button>
					)}
					{canManage && (
						<button type="button" className="btn btn-secondary btn-sm" disabled={busy}
							onClick={() => void go(() => openBillingPortal(venue.id), "Could not open billing. Please try again.")}>
							{busy ? "Opening…" : "Manage billing"}
						</button>
					)}
				</div>
			)}
			{canStart && waiting && (
				<p className="business-listing-detail">You can start now: the listing begins straight away and your profile shows in search once our team has approved the venue.</p>
			)}
			{billing?.testMode && (canStart || canManage) && (
				<p className="business-listing-detail">Test mode: no real payments. Use card 4242 4242 4242 4242, any future date and any CVC.</p>
			)}
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</section>
	);
}
