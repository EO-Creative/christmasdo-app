import { useEffect, useState } from "react";
import { LISTING_PRICE_PENCE_PER_MONTH, venueCategoryLabel } from "../../shared/venue-profile.ts";
import { SignInForm } from "../auth/SignInForm";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { formatMoney } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import { fetchBilling, fetchBusinessMe, openBillingPortal, type BillingOverviewDto, type BusinessMe } from "./business-api";
import { ListingStatusCard } from "./ListingStatusCard";
import { claimStatusLabel, venueEditorHref, venueStatusLabel, venueStatusPillClass } from "./venue-labels";
import "./business.css";

/** `/business` — Christmas Do for venues: what a profile does, and the signed-in account's venues. */
export function BusinessPage() {
	useDocumentTitle("Christmas Do for venues");
	const { user } = useAuth();
	const price = formatMoney(LISTING_PRICE_PENCE_PER_MONTH);
	return (
		<div className="page business-page">
			<header className="business-hero">
				<p className="eyebrow">For venues</p>
				<h1>Get your venue in front of office party planners</h1>
				<p className="lead">
					Teams use Christmas Do to find somewhere for their Christmas do. Claim your venue to add what planners
					need to choose you: a description, seated and standing capacity, price per head and private hire.
				</p>
			</header>

			<div className="business-grid">
				<section className="card" aria-labelledby="business-how-heading">
					<h2 id="business-how-heading">How it works</h2>
					<ol className="business-steps">
						<li><strong>Find your venue</strong> in the <Link to="/venues">venue finder</Link> and choose “Is this your venue?”, or <Link to="/business/venues/new">add a venue that isn’t on the map</Link>.</li>
						<li><strong>Verify it.</strong> Sign in with an email at your venue’s website domain and you can manage it straight away. Otherwise our team checks your claim. We review every venue once before its profile goes public.</li>
						<li><strong>Fill in your profile.</strong> It shows on your venue’s search result with a “Verified venue” badge while you’re listed.</li>
					</ol>
				</section>
				<section className="card business-price-card" aria-labelledby="business-price-heading">
					<h2 id="business-price-heading">Listing</h2>
					<p className="business-price"><span className="business-price-amount">{price}</span> per venue per month</p>
					<p className="card-lead">Claiming and editing your profile are free. Your profile shows in search while your listing is active.</p>
					<p className="business-muted">
						Pay monthly by card through Stripe, one listing per venue. Cancel any time from “Manage billing”: your listing
						runs to the end of the month you’ve paid for. You can start while our team reviews your venue; it shows in
						search once approved.
					</p>
				</section>
			</div>

			{user === undefined && <p className="loading-card" role="status">Checking who you are…</p>}
			{user === null && (
				<section className="card business-signin">
					<SignInForm
						heading="Sign in to manage your venue"
						lead="Use your work email: if it matches your venue’s website, you can manage your venue straight away."
						returnTo="/business"
					/>
				</section>
			)}
			{user && <YourVenues />}
		</div>
	);
}

function YourVenues() {
	const [data, setData] = useState<BusinessMe>();
	const [billing, setBilling] = useState<BillingOverviewDto>();
	const [error, setError] = useState("");
	const [portalError, setPortalError] = useState("");
	const [opening, setOpening] = useState(false);

	useEffect(() => {
		let cancelled = false;
		fetchBusinessMe()
			.then((result) => { if (!cancelled) setData(result); })
			.catch((caught) => { if (!cancelled) setError(errorMessage(caught, "Could not load your venues.")); });
		fetchBilling().then((result) => { if (!cancelled) setBilling(result); }).catch(() => undefined);
		return () => { cancelled = true; };
	}, []);

	const manageBilling = async () => {
		setOpening(true);
		setPortalError("");
		try {
			window.location.assign((await openBillingPortal()).url);
		} catch (caught) {
			setPortalError(errorMessage(caught, "Could not open billing. Please try again."));
			setOpening(false);
		}
	};

	if (error) return <p className="alert alert-error" role="alert">{error}</p>;
	if (!data) return <p className="loading-card" role="status">Loading your venues…</p>;
	const pendingClaims = data.claims.filter((claim) => claim.status !== "approved");
	// Listings this account still pays for although it no longer manages the venue.
	const paidElsewhere = billing?.subscriptions.filter((item) => item.paidByYou && !data.venues.some((venue) => venue.id === item.venueId)) ?? [];
	return (
		<section className="business-yours" aria-labelledby="business-yours-heading">
			<div className="business-yours-header">
				<h2 id="business-yours-heading" className="section-title">Your venues</h2>
				<div className="cluster">
					<Link to="/venues" className="btn btn-secondary btn-sm">Find your venue</Link>
					<Link to="/business/venues/new" className="btn btn-primary btn-sm">Add a new venue</Link>
					{billing?.configured && billing.hasBillingAccount && (
						<button type="button" className="btn btn-secondary btn-sm" disabled={opening} onClick={() => void manageBilling()}>
							{opening ? "Opening…" : "Manage billing"}
						</button>
					)}
					{data.isSiteAdmin && <Link to="/business/admin" className="btn btn-ghost btn-sm">Site admin</Link>}
				</div>
			</div>
			<div role="alert">{portalError && <p className="alert alert-error">{portalError}</p>}</div>
			{paidElsewhere.length > 0 && (
				<p className="alert alert-info">
					You still pay for {paidElsewhere.map((item) => item.venueName ?? "a venue").join(", ")}, which you no longer manage.
					Use “Manage billing” to cancel if you no longer want to.
				</p>
			)}
			{data.venues.length === 0 && (
				<div className="card empty-state">
					<p className="empty-state-icon" aria-hidden="true">🏠</p>
					<p>No venues yet. Find yours in the venue finder and choose “Is this your venue?”.</p>
				</div>
			)}
			<ul className="business-venue-list">
				{data.venues.map((venue) => (
					<li key={venue.id} className="card business-venue-card">
						<div className="business-venue-head">
							<div>
								<h3><Link to={venueEditorHref(venue.id)}>{venue.name}</Link></h3>
								<p className="business-muted">{venueCategoryLabel(venue.venueType, venue.category)}{venue.address ? ` · ${venue.address}` : ""}</p>
							</div>
							<span className={venueStatusPillClass(venue.status)}>{venueStatusLabel[venue.status]}</span>
						</div>
						<ListingStatusCard venue={venue} billing={billing} />
						<Link to={venueEditorHref(venue.id)} className="btn btn-secondary btn-sm">Edit profile</Link>
					</li>
				))}
			</ul>
			{pendingClaims.length > 0 && (
				<section className="card" aria-labelledby="business-claims-heading">
					<h3 id="business-claims-heading">Your claims</h3>
					<ul className="business-claim-list">
						{pendingClaims.map((claim) => (
							<li key={claim.id}>
								<span>{claim.venueName}</span>
								<span className={claim.status === "rejected" ? "pill pill-festive" : "pill pill-gold"}>{claimStatusLabel[claim.status]}</span>
							</li>
						))}
					</ul>
				</section>
			)}
		</section>
	);
}
