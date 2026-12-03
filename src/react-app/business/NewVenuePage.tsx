import { useId, useState, type FormEvent } from "react";
import { VENUE_ADDRESS_MAX } from "../../shared/venue-profile.ts";
import { SignInForm } from "../auth/SignInForm";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { errorMessage, requestJson } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import type { GeocodingResult, LocationSearchResponse } from "../lib/location";
import { navigate } from "../lib/router";
import { createVenue } from "./business-api";
import { emptyDraft, fieldsFromDraft, type ProfileDraft } from "./profile-draft";
import { venueEditorHref } from "./venue-labels";
import { VenueProfileForm } from "./VenueProfileForm";
import "./business.css";

/** `/business/venues/new` — add a venue that isn't in map data (reviewed before it goes public). */
export function NewVenuePage() {
	useDocumentTitle("Add your venue · Christmas Do");
	const { user } = useAuth();
	const id = useId();
	const [draft, setDraft] = useState<ProfileDraft>(emptyDraft);
	const [address, setAddress] = useState("");
	const [place, setPlace] = useState<GeocodingResult>();
	const [locating, setLocating] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	if (user === undefined) return <div className="page"><p className="loading-card" role="status">Checking who you are…</p></div>;
	if (user === null) {
		return (
			<div className="page business-page business-narrow">
				<section className="card">
					<SignInForm heading="Sign in to add your venue" returnTo="/business/venues/new" />
				</section>
			</div>
		);
	}

	const locate = async () => {
		setError("");
		setPlace(undefined);
		if (address.trim().length < 3) {
			setError("Enter the venue’s address, including the town and postcode.");
			return;
		}
		setLocating(true);
		try {
			const data = await requestJson<LocationSearchResponse>(`/api/geocode?q=${encodeURIComponent(address.trim())}`);
			const found = data.results?.[0];
			if (!found) setError("We couldn’t find that address. Check the postcode and try again.");
			else setPlace(found);
		} catch (caught) {
			setError(errorMessage(caught, "Address search is unavailable right now. Please try again."));
		} finally {
			setLocating(false);
		}
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setError("");
		if (!place) {
			setError("Find the address on the map first.");
			return;
		}
		let fields;
		try {
			fields = fieldsFromDraft(draft);
		} catch (caught) {
			setError(errorMessage(caught, "Check the form and try again."));
			return;
		}
		setBusy(true);
		try {
			const { venue } = await createVenue({ ...fields, address: address.trim(), lat: place.lat, lon: place.lon });
			navigate(venueEditorHref(venue.id));
		} catch (caught) {
			setError(errorMessage(caught, "Could not add the venue. Please try again."));
			setBusy(false);
		}
	};

	return (
		<div className="page business-page business-narrow">
			<p className="eyebrow">For venues</p>
			<h1>Add a venue that isn’t on the map</h1>
			<p className="lead">
				If your venue already appears in the <Link to="/venues">venue finder</Link>, claim it there instead.
				New venues are checked by our team before they show in search.
			</p>
			<form className="card stack" onSubmit={submit}>
				<div className="field">
					<label htmlFor={`${id}-address`}>Address</label>
					<p className="field-hint" id={`${id}-address-hint`}>Street, town and postcode, so we can place it on the map.</p>
					<div className="business-locate">
						<input
							id={`${id}-address`}
							className="input"
							value={address}
							maxLength={VENUE_ADDRESS_MAX}
							required
							aria-describedby={`${id}-address-hint ${id}-address-status`}
							onChange={(event) => {
								setAddress(event.target.value);
								setPlace(undefined);
							}}
						/>
						<button type="button" className="btn btn-secondary" onClick={locate} disabled={locating}>{locating ? "Finding…" : "Find on map"}</button>
					</div>
					<p className="field-hint" id={`${id}-address-status`} role="status" aria-live="polite">
						{place ? `Found: ${place.label}` : ""}
					</p>
				</div>
				<VenueProfileForm draft={draft} onChange={setDraft} hideAddress />
				{error && <p className="alert alert-error" role="alert">{error}</p>}
				<div className="cluster">
					<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Adding…" : "Send for review"}</button>
					<Link to="/business" className="btn btn-ghost">Cancel</Link>
				</div>
			</form>
		</div>
	);
}
