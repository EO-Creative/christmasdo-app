import { useId, useState, type FormEvent } from "react";
import { isGeoapifyPlaceId, isVenueSourceKey } from "../../shared/venue-key.ts";
import { VENUE_CLAIM_NOTE_MAX } from "../../shared/venue-profile.ts";
import { SignInForm } from "../auth/SignInForm";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import { claimVenue, type ManagedVenueDto, type VenueClaimDto } from "./business-api";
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
	const name = (params.get("name") ?? "").trim().slice(0, 120) || "this venue";
	const [note, setNote] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [result, setResult] = useState<{ claim: VenueClaimDto; venue: ManagedVenueDto | null }>();

	if (!isVenueSourceKey(sourceKey) || !isGeoapifyPlaceId(placeId)) {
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
			<h1>Claim {name}</h1>
			{user === undefined && <p className="loading-card" role="status">Checking who you are…</p>}
			{user === null && (
				<section className="card">
					<SignInForm
						heading="First, sign in with your work email"
						lead="If your email address is at the venue’s website domain (for example you@yourvenue.co.uk), your claim is approved straight away."
						returnTo={`${window.location.pathname}${window.location.search}`}
					/>
				</section>
			)}
			{user && !result && (
				<form className="card stack" onSubmit={submit}>
					<p>
						You’re signed in as <strong>{user.email}</strong>. If that address is at the venue’s website domain, we’ll
						approve your claim straight away. Otherwise a member of our team checks it, usually within a few days.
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
							<p className="alert alert-success">Verified: you manage {result.venue.name} now.</p>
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
