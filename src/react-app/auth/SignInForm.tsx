import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { ApiRequestError, errorMessage } from "../lib/api";
import { requestMagicLink, type MagicLinkRequest } from "./auth-api";
import "./auth.css";

const RESEND_COOLDOWN_SECONDS = 60;

export interface SignInFormProps {
	/** Same-site path to land on after the link is opened. */
	returnTo?: string;
	/** Attach the email to this browser's membership of a party (invitees). */
	partyId?: string;
	memberId?: string;
	/** Heading level 2 text; omit to render without a heading (embedded in another card). */
	heading?: string;
	lead?: ReactNode;
	submitLabel?: string;
	/** Hint under the email field. */
	hint?: ReactNode;
}

/** Email → "Check your inbox" with a resend cooldown. Shared by sign-in, party creation and invitees. */
export function SignInForm({
	returnTo, partyId, memberId, heading, lead, submitLabel = "Email me a sign-in link", hint,
}: SignInFormProps) {
	const id = useId();
	const [email, setEmail] = useState("");
	const [sentTo, setSentTo] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [cooldown, setCooldown] = useState(0);

	useEffect(() => {
		if (cooldown <= 0) return;
		const timer = window.setTimeout(() => setCooldown((seconds) => seconds - 1), 1000);
		return () => window.clearTimeout(timer);
	}, [cooldown]);

	const send = async (address: string) => {
		setError("");
		setBusy(true);
		try {
			const body: MagicLinkRequest = { email: address.trim() };
			if (returnTo) body.returnTo = returnTo;
			if (partyId) body.partyId = partyId;
			if (partyId && memberId) body.memberId = memberId;
			await requestMagicLink(body);
			setSentTo(address.trim());
			setCooldown(RESEND_COOLDOWN_SECONDS);
		} catch (caught) {
			if (caught instanceof ApiRequestError && caught.status === 429) setCooldown(RESEND_COOLDOWN_SECONDS);
			setError(errorMessage(caught, "Could not send the sign-in link. Please try again."));
		} finally {
			setBusy(false);
		}
	};

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		void send(email);
	};

	if (sentTo) {
		return (
			<div className="auth-sent" role="status" aria-live="polite">
				<p className="auth-sent-icon" aria-hidden="true">📬</p>
				<h2 className="auth-sent-title">Check your inbox</h2>
				<p>We’ve sent a sign-in link to <strong className="auth-email">{sentTo}</strong>. It works once and expires in 15 minutes.</p>
				<p className="field-hint">Can’t see it? Check spam or promotions. You can close this tab — the link signs you in wherever you open it.</p>
				<div className="cluster">
					<button type="button" className="btn btn-secondary btn-sm" disabled={busy || cooldown > 0} onClick={() => void send(sentTo)}>
						{cooldown > 0 ? `Resend in ${cooldown}s` : busy ? "Sending…" : "Resend the link"}
					</button>
					<button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSentTo(""); setError(""); }}>
						Use a different email
					</button>
				</div>
				<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
			</div>
		);
	}

	return (
		<form className="auth-form" onSubmit={submit} aria-labelledby={heading ? `${id}-heading` : undefined}>
			{heading && <h2 id={`${id}-heading`}>{heading}</h2>}
			{lead && <p className="card-lead">{lead}</p>}
			<div className="field">
				<label htmlFor={`${id}-email`}>Email address</label>
				<input id={`${id}-email`} className="input" type="email" inputMode="email" autoComplete="email" required maxLength={254}
					value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@company.com"
					aria-describedby={`${id}-hint`} />
				<p className="field-hint" id={`${id}-hint`}>{hint ?? "No password needed: we’ll email you a link that signs you in."}</p>
			</div>
			<button type="submit" className="btn btn-primary btn-block" disabled={busy || cooldown > 0 || !email.trim()}>
				{busy ? "Sending…" : cooldown > 0 ? `Try again in ${cooldown}s` : submitLabel}
			</button>
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</form>
	);
}
