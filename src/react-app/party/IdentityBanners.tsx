/**
 * Party-page banners about who you are here when signed in:
 * - IdentityMismatchBanner: the account is one person in this party, but this browser joined as another
 *   (e.g. someone else's sign-in link was opened here). Nothing is shown or written until answered.
 * - LinkAccountBanner: this browser's place has no account yet — offer to link it (explicit, never automatic).
 */
import { useState } from "react";
import { linkMembershipToAccount } from "../auth/auth-api";
import { useAuth } from "../auth/auth-context";
import { errorMessage } from "../lib/api";
import { maskEmail, useAcknowledged, useIdentityAckKey } from "./identity";
import { usePartyContext } from "./party-context";

export function IdentityMismatchBanner() {
	const { party, me, browserMember, refresh } = usePartyContext();
	const { user, signOut } = useAuth();
	const [, acknowledge] = useAcknowledged(useIdentityAckKey());
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!user || !me || !browserMember) return null;

	const continueAs = async () => {
		acknowledge();
		await refresh();
	};
	const leave = async () => {
		setBusy(true);
		setError("");
		try {
			await signOut();
		} catch (caught) {
			setError(errorMessage(caught, "Could not sign out. Please try again."));
			setBusy(false);
		}
	};

	return (
		<section className="card identity-banner" role="alertdialog" aria-labelledby="identity-heading" aria-describedby="identity-text">
			<h2 id="identity-heading"><span aria-hidden="true">🤔 </span>Who are you in {party.name}?</h2>
			<p id="identity-text">
				You’re signed in as <strong className="auth-email">{maskEmail(user.email)}</strong>, who is <strong>{me.name}</strong> here.
				This browser joined as <strong>{browserMember.name}</strong>.
			</p>
			<div className="cluster">
				<button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void leave()}>Sign out</button>
				<button type="button" className="btn btn-primary" disabled={busy} onClick={() => void continueAs()}>Continue as {me.name}</button>
			</div>
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</section>
	);
}

export function LinkAccountBanner() {
	const { partyId, me, browserMember, refresh } = usePartyContext();
	const { user, refresh: refreshAuth } = useAuth();
	const [dismissed, dismiss] = useAcknowledged(`link-dismissed:${partyId}:${me?.id ?? ""}`);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	if (!user || !me || me.hasAccount || browserMember || dismissed) return null;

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
		<section className="alert identity-link" aria-labelledby="link-heading">
			<div>
				<strong id="link-heading">Link {me.name} to your account?</strong>
				<span className="identity-link-detail"> Then you’re {me.name} on every device where you sign in as {user.email}.</span>
			</div>
			<div className="cluster">
				<button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void link()}>{busy ? "Linking…" : `Link ${me.name}`}</button>
				<button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={dismiss}>Not now</button>
			</div>
			<div role="alert" className="identity-link-error">{error}</div>
		</section>
	);
}
