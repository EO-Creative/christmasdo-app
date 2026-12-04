import { useEffect, useState, type FormEvent } from "react";
import { SignInForm } from "../auth/SignInForm";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { ApiRequestError, errorMessage } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import {
	fetchBilling, fetchManagedVenue, resubmitVenue, syncCheckout, updateVenue, type BillingOverviewDto, type CheckoutSyncStatus, type ManagedVenueDto,
} from "./business-api";
import { ListingStatusCard } from "./ListingStatusCard";
import { draftFromVenue, fieldsFromDraft, type ProfileDraft } from "./profile-draft";
import { venueStatusLabel, venueStatusPillClass } from "./venue-labels";
import { VenueProfileForm } from "./VenueProfileForm";
import "./business.css";

/** What to say after returning from Stripe Checkout; "paid" only when the payment was linked to this venue. */
function checkoutNotice(status: CheckoutSyncStatus, testOnly: boolean): { kind: "success" | "info"; text: string } {
	switch (status) {
		case "complete":
			return testOnly
				? { kind: "info", text: "Test payment received — listings go live once real payments are switched on." }
				: { kind: "success", text: "Thank you! Your listing is paid for." };
		case "duplicate":
			return { kind: "info", text: "This venue already had a listing, so we cancelled the new subscription and refunded your payment." };
		case "cancelled":
			return { kind: "info", text: "We couldn’t attach that payment to this venue, so we cancelled it and refunded you." };
		case "open":
			return { kind: "info", text: "Your payment hasn’t finished yet. If you closed the payment page, you haven’t been charged." };
		case "expired":
			return { kind: "info", text: "That payment page expired before payment. You haven’t been charged." };
		default:
			return { kind: "info", text: "We’re confirming your payment; your listing updates in a minute." };
	}
}

/** `/business/venues/:venueId` — a manager edits their venue's profile. */
export function VenueEditorPage({ venueId }: { venueId: string }) {
	const { user } = useAuth();
	const [venue, setVenue] = useState<ManagedVenueDto>();
	const [draft, setDraft] = useState<ProfileDraft>();
	const [loadError, setLoadError] = useState("");
	const [error, setError] = useState("");
	const [saved, setSaved] = useState("");
	const [busy, setBusy] = useState(false);
	useDocumentTitle(venue ? `${venue.name} · Christmas Do for venues` : "Your venue · Christmas Do");

	// Billing: the listing's subscription, and the return from Stripe Checkout (?billing=success|cancelled).
	const [billing, setBilling] = useState<BillingOverviewDto>();
	const [billingNotice, setBillingNotice] = useState<{ kind: "success" | "info"; text: string }>();
	const [{ returned, sessionId }] = useState(() => {
		const params = new URLSearchParams(window.location.search);
		return { returned: params.get("billing"), sessionId: params.get("session_id") };
	});
	useEffect(() => {
		if (!user) return;
		let cancelled = false;
		if (returned) window.history.replaceState(window.history.state, "", window.location.pathname);
		(async () => {
			if (returned === "cancelled") setBillingNotice({ kind: "info", text: "Payment cancelled. You haven’t been charged." });
			if (returned === "success" && sessionId) {
				const status: CheckoutSyncStatus = await syncCheckout(sessionId).then((result) => result.status).catch(() => "pending" as const);
				const testOnly = await fetchBilling().then((data) => data.testMode && !data.testListingsLive).catch(() => false);
				if (cancelled) return;
				setBillingNotice(checkoutNotice(status, testOnly));
				const { venue: refreshed } = await fetchManagedVenue(venueId).catch(() => ({ venue: undefined }));
				if (!cancelled && refreshed) setVenue(refreshed);
			}
			const overview = await fetchBilling().catch(() => undefined);
			if (!cancelled) setBilling(overview);
		})();
		return () => { cancelled = true; };
	}, [user, venueId, returned, sessionId]);

	useEffect(() => {
		if (!user) return;
		let cancelled = false;
		fetchManagedVenue(venueId)
			.then(({ venue: loaded }) => {
				if (cancelled) return;
				setVenue(loaded);
				setDraft(draftFromVenue(loaded));
			})
			.catch((caught) => {
				if (cancelled) return;
				setLoadError(caught instanceof ApiRequestError && caught.status === 403
					? "You don’t manage this venue. If it’s yours, claim it from the venue finder."
					: errorMessage(caught, "Could not load this venue."));
			});
		return () => { cancelled = true; };
	}, [user, venueId]);

	if (user === undefined) return <div className="page"><p className="loading-card" role="status">Checking who you are…</p></div>;
	if (user === null) {
		return (
			<div className="page business-page business-narrow">
				<section className="card"><SignInForm heading="Sign in to edit your venue" returnTo={window.location.pathname} /></section>
			</div>
		);
	}
	if (loadError) {
		return (
			<div className="page business-page business-narrow">
				<p className="alert alert-error" role="alert">{loadError}</p>
				<Link to="/business" className="btn btn-secondary">Your venues</Link>
			</div>
		);
	}
	if (!venue || !draft) return <div className="page"><p className="loading-card" role="status">Loading your venue…</p></div>;

	const save = async (event: FormEvent) => {
		event.preventDefault();
		setError("");
		setSaved("");
		let fields;
		try {
			fields = fieldsFromDraft(draft);
		} catch (caught) {
			setError(errorMessage(caught, "Check the form and try again."));
			return;
		}
		setBusy(true);
		try {
			const { venue: updated } = await updateVenue(venue.id, fields);
			setVenue(updated);
			setDraft(draftFromVenue(updated));
			setSaved("Saved.");
		} catch (caught) {
			setError(errorMessage(caught, "Could not save. Please try again."));
		} finally {
			setBusy(false);
		}
	};

	const resubmit = async () => {
		setError("");
		try {
			setVenue((await resubmitVenue(venue.id)).venue);
		} catch (caught) {
			setError(errorMessage(caught, "Could not send it for review. Please try again."));
		}
	};

	return (
		<div className="page business-page business-narrow">
			<p className="eyebrow"><Link to="/business">Your venues</Link></p>
			<div className="business-venue-head">
				<h1>{venue.name}</h1>
				<span className={venueStatusPillClass(venue.status)}>{venueStatusLabel[venue.status]}</span>
			</div>
			{venue.status === "pending_review" && (
				<p className="alert alert-info">
					{venue.review.reason === "changed"
						? "You changed the venue’s name or website, so our team is checking it again. It’s hidden from search until then."
						: "Our team checks every venue before its profile shows in search. You can keep editing meanwhile."}
				</p>
			)}
			{venue.status === "rejected" && (
				<div className="alert alert-error">
					<p>This venue wasn’t approved. Check the details, then send it for review again.</p>
					<button type="button" className="btn btn-secondary btn-sm" onClick={resubmit}>Send for review again</button>
				</div>
			)}
			<div role="status" aria-live="polite">
				{billingNotice && <p className={`alert ${billingNotice.kind === "success" ? "alert-success" : "alert-info"}`}>{billingNotice.text}</p>}
			</div>
			<ListingStatusCard venue={venue} billing={billing} />
			<form className="card stack" onSubmit={save}>
				<h2>Profile</h2>
				{venue.sourceKey && <p className="field-hint">The venue’s location comes from map data. Search results keep the map’s name and address; your profile adds to them.</p>}
				{venue.status === "published" && <p className="field-hint">Changing the name or website sends the venue back for a quick review; other changes show straight away.</p>}
				<VenueProfileForm draft={draft} onChange={setDraft} />
				{error && <p className="alert alert-error" role="alert">{error}</p>}
				<p role="status" aria-live="polite" className="business-saved">{saved}</p>
				<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save profile"}</button>
			</form>
		</div>
	);
}
