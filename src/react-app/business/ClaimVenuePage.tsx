import { useEffect, useId, useState, type FormEvent } from "react";
import { isGeoapifyPlaceId, isVenueSourceKey } from "../../shared/venue-key.ts";
import { VENUE_CLAIM_NOTE_MAX } from "../../shared/venue-profile.ts";
import { SignInForm } from "../auth/SignInForm";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import { claimVenue, lookupPlace, type ManagedVenueDto, type VenueClaimDto } from "./business-api";
import { venueEditorHref } from "./venue-labels";
import "./business.css";

/** `/business/claim?sourceKey=…&placeId=…&name=…` — claim a map venue. */
export function ClaimVenuePage() {
	useDocumentTitle("Claim your venue · Christmas Do");
	const { user } = useAuth();
	const id = useId();
	const params = new URLSearchParams(window.location.search);
	const sourceKey = params.get("sourceKey") ?? "";
	const placeId = params.get("placeId") ?? "";
	// From the link: shown only as "unverified" until the server reads the place from map data.
	const linkName = (params.get("name") ?? "").trim().slice(0, 120);
	const valid = isVenueSourceKey(sourceKey) && isGeoapifyPlaceId(placeId);
	const [place, setPlace] = useState<{ name: string; address: string | null }>();
	const [lookupError, setLookupError] = useState("");
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [result, setResult] = useState<{ claim: VenueClaimDto; venue: ManagedVenueDto | null }>();

	useEffect(() => {
		if (!user || !valid) return;
		let cancelled = false;
		lookupPlace(placeId, sourceKey)
			.then(({ place: found }) => { if (!cancelled) setPlace(found); })
			.catch((caught) => { if (!cancelled) setLookupError(errorMessage(caught, "We couldn’t look this venue up. Please try again.")); });
		return () => { cancelled = true; };
	}, [user, valid, placeId, sourceKey]);

	if (!valid) {
		return (
			<div className="page business-page">
				<div className="card empty-state">
					<h1>This claim link is incomplete</h1>
					<p>Find your venue in the venue finder and choose “Is this your venue?” on its result.</p>
					<Link to="/venues" className="btn btn-primary">Find your venue</Link>
				</div>
			</div>
		);
	}

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			setResult(await claimVenue({ sourceKey, placeId, ...(note.trim() ? { note: note.trim() } : {}) }));
		} catch (caught) {
			setError(errorMessage(caught, "Could not send your claim. Please try again."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="page business-page business-narrow">
			<p className="eyebrow">For venues</p>
			<h1>{place ? `Claim ${place.name}` : "Claim your venue"}</h1>
			{place?.address && <p className="business-muted">{place.address}</p>}
			{!place && linkName && <p className="business-muted">From your link: “{linkName}” (not yet checked against map data)</p>}
			{user === undefined && <p className="loading-card" role="status">Checking who you are…</p>}
			{user === null && (
				<section className="card">
					<SignInForm
						heading="First, sign in with your work email"
						lead="If your email address is at the venue’s website domain (for example you@yourvenue.co.uk), you can manage it straight away."
						returnTo={`${window.location.pathname}${window.location.search}`}
					/>
				</section>
			)}
			{user && !result && lookupError && <p className="alert alert-error" role="alert">{lookupError}</p>}
			{user && !result && !place && !lookupError && <p className="loading-card" role="status">Looking up the venue…</p>}
			{user && !result && place && (
				<form className="card stack" onSubmit={submit}>
					<p>
						You’re signed in as <strong>{user.email}</strong>. If that address is at the venue’s own website domain, you
						can manage it straight away; otherwise our team checks your claim first. Either way, we review each venue
						once before its profile shows in search.
					</p>
					<div className="field">
						<label htmlFor={`${id}-note`}>Anything that helps us check? <span className="optional">(optional)</span></label>
						<p className="field-hint" id={`${id}-note-hint`}>Your role, and how we can confirm it (for example the venue’s phone number).</p>
						<textarea
							id={`${id}-note`}
							className="input business-textarea"
							rows={3}
							maxLength={VENUE_CLAIM_NOTE_MAX}
							value={note}
							aria-describedby={`${id}-note-hint`}
							onChange={(event) => setNote(event.target.value)}
						/>
					</div>
					{error && <p className="alert alert-error" role="alert">{error}</p>}
					<div className="cluster">
						<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Sending…" : "Claim this venue"}</button>
						<Link to="/business" className="btn btn-ghost">Cancel</Link>
					</div>
				</form>
			)}
			{result && (
				<section className="card stack" role="status">
					{result.venue ? (
						<>
							<p className="alert alert-success">Verified: you manage {result.venue.name} now. Our team will review it before it shows in search.</p>
							<Link to={venueEditorHref(result.venue.id)} className="btn btn-primary">Fill in your profile</Link>
						</>
					) : (
						<>
							<p className="alert alert-info">Thanks. Your claim is waiting for review; you’ll see it on your venues page.</p>
							<Link to="/business" className="btn btn-secondary">Go to your venues</Link>
						</>
					)}
				</section>
			)}
		</div>
	);
}
