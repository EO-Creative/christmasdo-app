import { useId, useState, type FormEvent } from "react";
import { ClaimGuestPicker } from "../guests/ClaimGuestPicker";
import { signInHref } from "../auth/auth-api";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { hasAccountParty } from "../lib/storage";
import { partyTabHref } from "./links";
import { errorMessage } from "../lib/api";
import { formatDateTime, formatMoney } from "../lib/format";
import { usePartyContext } from "./party-context";

/** Shown instead of the tabs until this browser joins the party. */
export function JoinPrompt() {
	const { party, partyId, members, api, refresh, isAdmin } = usePartyContext();
	const { user } = useAuth();
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const inputId = useId();

	const join = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		setBusy(true);
		try {
			await api(`/api/parties/${partyId}/members`, { method: "POST", json: { name: name.trim() } });
			await refresh();
		} catch (caught) {
			setError(errorMessage(caught, "Could not join the party. Please try again."));
			setBusy(false);
		}
	};

	// Only people on the app: organiser-added names nobody has picked up appear in the picker instead.
	const joined = members.filter((member) => member.onApp !== false);
	const shown = joined.slice(0, 8);
	return (
		<section className="card join-card" aria-labelledby="join-heading">
			<p className="eyebrow">{isAdmin ? "Organiser access on this device" : "You’re invited"}</p>
			<h2 id="join-heading">Join {party.name}</h2>
			<ul className="join-facts">
				{party.eventDate && <li><span aria-hidden="true">📅</span> {formatDateTime(party.eventDate, party.startTime)}</li>}
				{party.areaLabel && <li><span aria-hidden="true">📍</span> {party.areaLabel}</li>}
				{party.budgetPerHeadPence !== null && <li><span aria-hidden="true">💷</span> About {formatMoney(party.budgetPerHeadPence, party.currency)} per head</li>}
			</ul>
			{shown.length > 0 && (
				<p className="join-going">
					<strong>{joined.length} {joined.length === 1 ? "person has" : "people have"} joined:</strong>{" "}
					{shown.map((member) => member.name).join(", ")}{joined.length > shown.length ? ` and ${joined.length - shown.length} more` : ""}
				</p>
			)}
			{user === null && hasAccountParty(partyId) && (
				<div className="alert join-account-hint" role="note">
					<span>You’ve used this party with an account — sign in instead to pick up where you left off.</span>
					<Link to={signInHref(partyTabHref(partyId, "overview"))} className="btn btn-primary btn-sm">Sign in</Link>
				</div>
			)}
			<ClaimGuestPicker />
			<form className="join-form" onSubmit={join}>
				<div className="field">
					<label htmlFor={inputId}>What should we call you?</label>
					<input id={inputId} className="input" value={name} onChange={(event) => setName(event.target.value)}
						maxLength={60} required autoComplete="nickname" placeholder="e.g. Sam from Accounts" aria-describedby={`${inputId}-hint`} />
					<p className="field-hint" id={`${inputId}-hint`}>
						{user
							? <>Shown to everyone in this party. You’re signed in, so you’ll be recognised on all your devices.</>
							: <>Shown to everyone in this party. No account or email needed.</>}
					</p>
				</div>
				<button type="submit" className="btn btn-primary btn-lg" disabled={busy || !name.trim()}>
					{busy ? "Joining…" : "Join the party"}
				</button>
				<p className="field-error" role="alert">{error}</p>
			</form>
		</section>
	);
}
