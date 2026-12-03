/**
 * Overview cards that tie a party to accounts:
 * - SecurePartyCard: a legacy party (run by an organiser link) can be secured with the organiser's account.
 * - OtherDevicesCard: a guest adds an email so the party works on their other devices (optional).
 * - DeletePartyCard: the organiser's danger zone.
 */
import { useId, useState, type FormEvent } from "react";
import { linkMembershipToAccount, signInHref } from "../auth/auth-api";
import { useAuth } from "../auth/auth-context";
import { SignInForm } from "../auth/SignInForm";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { navigate } from "../lib/router";
import { forgetParty, setAdminToken } from "../lib/storage";
import { partyTabHref } from "./links";
import { usePartyContext } from "./party-context";

export function SecurePartyCard() {
	const { partyId, isAdmin, organiserSecured, api, refresh } = usePartyContext();
	const { user, refresh: refreshAuth } = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!isAdmin || organiserSecured) return null;

	const secure = async () => {
		setBusy(true);
		setError("");
		try {
			await api(`/api/parties/${partyId}/claim-organiser`, { method: "POST" });
			// The organiser link no longer works; the account is the organiser everywhere.
			setAdminToken(partyId, null);
			await refresh();
			void refreshAuth();
		} catch (caught) {
			setError(errorMessage(caught, "Could not secure the party. Please try again."));
			setBusy(false);
		}
	};

	return (
		<section className="card account-card account-card-secure" aria-labelledby="secure-heading">
			<h2 id="secure-heading"><span aria-hidden="true">🔐 </span>Secure this party with your account</h2>
			<p className="card-lead">
				Right now anyone holding the organiser link can change this party. Link it to your email instead: you’ll be the
				organiser on any device you sign in on, and the old organiser link stops working.
			</p>
			{user ? (
				<>
					<button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void secure()}>
						{busy ? "Securing…" : `Secure with ${user.email}`}
					</button>
					<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
				</>
			) : user === null ? (
				<Link to={signInHref(partyTabHref(partyId, "overview"))} className="btn btn-primary btn-block">Sign in to secure it</Link>
			) : null}
		</section>
	);
}

export function OtherDevicesCard() {
	const { partyId, me, refresh } = usePartyContext();
	const { user, refresh: refreshAuth } = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!me || me.hasAccount || user === undefined) return null;

	if (user) {
		// Signed in, but this membership came from this browser: linking it is an explicit choice.
		const link = async () => {
			setBusy(true);
			setError("");
			try {
				await linkMembershipToAccount(partyId);
				await refresh();
				void refreshAuth();
			} catch (caught) {
				setError(errorMessage(caught, "Could not link your account. Please try again."));
				setBusy(false);
			}
		};
		return (
			<section className="card account-card" aria-labelledby="devices-heading">
				<h2 id="devices-heading"><span aria-hidden="true">📱 </span>Use this party on all your devices</h2>
				<p className="card-lead">Link your place here (“{me.name}”) to {user.email}, so you’re recognised wherever you sign in.</p>
				<button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={() => void link()}>
					{busy ? "Linking…" : "Link to my account"}
				</button>
				<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
			</section>
		);
	}

	return (
		<section className="card account-card" aria-labelledby="devices-heading">
			<h2 id="devices-heading"><span aria-hidden="true">📱 </span>Use this party on your other devices</h2>
			<SignInForm
				partyId={partyId}
				memberId={me.id}
				returnTo={partyTabHref(partyId, "overview")}
				lead={<>Optional: get a sign-in link and you’ll be “{me.name}” on your phone, laptop or any browser. Your email is never shown to the party.</>}
				submitLabel="Get a sign-in link"
				hint="No password. Open the link on this device to link your place; skip this if you only use this device."
			/>
		</section>
	);
}

export function DeletePartyCard() {
	const { party, partyId, isAdmin, api } = usePartyContext();
	const { refresh: refreshAuth } = useAuth();
	const id = useId();
	const [open, setOpen] = useState(false);
	const [confirmText, setConfirmText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!isAdmin) return null;
	const matches = confirmText.trim().toLocaleLowerCase() === party.name.trim().toLocaleLowerCase();

	const remove = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (!matches) return;
		setBusy(true);
		setError("");
		try {
			await api(`/api/parties/${partyId}`, { method: "DELETE" });
			forgetParty(partyId);
			setAdminToken(partyId, null);
			void refreshAuth();
			navigate("/");
		} catch (caught) {
			setError(errorMessage(caught, "Could not delete the party. Please try again."));
			setBusy(false);
		}
	};

	return (
		<section className="card danger-zone" aria-labelledby={`${id}-heading`}>
			<h2 id={`${id}-heading`}>Danger zone</h2>
			<p className="card-lead">Deleting the party removes it for everyone: guests, dates, budget, Secret Santa, awards and the venue shortlist. This can’t be undone.</p>
			{!open ? (
				<button type="button" className="btn btn-danger" onClick={() => setOpen(true)}>Delete party…</button>
			) : (
				<form onSubmit={remove}>
					<div className="field">
						<label htmlFor={`${id}-confirm`}>Type the party name, <strong>{party.name}</strong>, to confirm</label>
						<input id={`${id}-confirm`} className="input" value={confirmText} autoComplete="off"
							onChange={(event) => setConfirmText(event.target.value)} />
					</div>
					<div className="cluster">
						<button type="submit" className="btn btn-danger" disabled={busy || !matches}>{busy ? "Deleting…" : "Delete this party"}</button>
						<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => { setOpen(false); setConfirmText(""); }}>Cancel</button>
					</div>
				</form>
			)}
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</section>
	);
}
