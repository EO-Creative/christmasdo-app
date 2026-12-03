import { useCallback, useEffect, useState } from "react";
import { Link } from "../components/Link";
import { ApiRequestError, errorMessage } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import { navigate } from "../lib/router";
import { previewMagicLink, safeReturnPath, verifyMagicLink, type VerifyPreview } from "./auth-api";
import { useAuth } from "./auth-context";
import "./auth.css";

type VerifyState =
	| { status: "checking" }
	| { status: "confirm"; preview: VerifyPreview }
	| { status: "signing-in"; preview: VerifyPreview }
	| { status: "retry"; message: string; preview?: VerifyPreview }
	| { status: "invalid"; message: string };

let capturedToken: string | null = null;

/**
 * Reads the token from `#token=…` (or a legacy `?token=…`) and strips it from the address bar at once,
 * so it never lingers in history or gets shared. Later calls (re-renders, StrictMode) return the
 * captured token.
 */
function takeTokenFromUrl(): string | null {
	const fromHash = new URLSearchParams(window.location.hash.slice(1)).get("token");
	const fromQuery = new URLSearchParams(window.location.search).get("token");
	const token = fromHash ?? fromQuery;
	if (token !== null) {
		capturedToken = /^[\w-]{43}$/.test(token) ? token : null;
		window.history.replaceState(window.history.state, "", window.location.pathname);
	}
	return capturedToken;
}

const incompleteMessage = "This sign-in link is incomplete. Open the latest email again, or ask for a new link.";

/** No Referer leaves this page while it is open (belt and braces: the token is in the fragment). */
function useNoReferrer(): void {
	useEffect(() => {
		const meta = document.createElement("meta");
		meta.name = "referrer";
		meta.content = "no-referrer";
		document.head.appendChild(meta);
		return () => meta.remove();
	}, []);
}

/**
 * `/auth/verify#token=…` — the link from the sign-in email. Nothing happens until the person confirms:
 * the page previews the link (read-only) and shows whose account it is, so mail scanners can't use the
 * link up and a forwarded link can't silently sign someone into another person's account. When the
 * link came from this browser for a place in a party, the person chooses whether to link it.
 */
export function VerifyPage() {
	useDocumentTitle("Sign in · Christmas Do");
	useNoReferrer();
	const { setUser, refresh } = useAuth();
	const [token] = useState(takeTokenFromUrl);
	const [state, setState] = useState<VerifyState>(() => token ? { status: "checking" } : { status: "invalid", message: incompleteMessage });

	const fail = useCallback((caught: unknown, preview?: VerifyPreview) => {
		if (caught instanceof ApiRequestError && caught.status === 400) setState({ status: "invalid", message: caught.message });
		else setState({ status: "retry", message: errorMessage(caught, "We couldn’t reach Christmas Do just now."), preview });
	}, []);

	const loadPreview = useCallback(() => {
		if (!token) return;
		previewMagicLink(token).then((preview) => setState({ status: "confirm", preview }), (caught) => fail(caught));
	}, [token, fail]);

	useEffect(loadPreview, [loadPreview]);

	const confirm = (preview: VerifyPreview, linkMembership: boolean) => {
		if (!token) return;
		setState({ status: "signing-in", preview });
		verifyMagicLink(token, linkMembership).then(({ user, returnTo }) => {
			setUser(user);
			void refresh();
			navigate(safeReturnPath(returnTo), { replace: true });
		}, (caught) => fail(caught, preview));
	};

	const preview = state.status === "confirm" || state.status === "signing-in" ? state.preview : undefined;
	const working = state.status === "signing-in";

	return (
		<div className="page auth-page">
			<section className="card auth-card" aria-labelledby="verify-heading">
				{state.status === "checking" && (
					<div role="status" aria-live="polite" className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">🔑</p>
						<h1 id="verify-heading">Checking your link…</h1>
					</div>
				)}
				{preview && (
					<div className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">🔑</p>
						<h1 id="verify-heading">Sign in as <span className="auth-email">{preview.email}</span>?</h1>
						{preview.membership ? (
							<>
								<p className="card-lead">
									This will also make you <strong>{preview.membership.memberName}</strong> in{" "}
									<strong>{preview.membership.partyName}</strong> on this account, on every device you sign in on.
								</p>
								<div className="auth-actions">
									<button type="button" className="btn btn-primary btn-lg btn-block" disabled={working} onClick={() => confirm(preview, true)}>
										{working ? "Signing you in…" : "Yes, that’s me"}
									</button>
									<button type="button" className="btn btn-ghost btn-block" disabled={working} onClick={() => confirm(preview, false)}>Just sign me in</button>
								</div>
							</>
						) : (
							<>
								<p className="card-lead">Only continue if this is your email address. If someone sent you this link, don’t use it.</p>
								<button type="button" className="btn btn-primary btn-lg btn-block" disabled={working} onClick={() => confirm(preview, false)}>
									{working ? "Signing you in…" : "Sign in"}
								</button>
							</>
						)}
						<p className="visually-hidden" role="status" aria-live="polite">{working ? "Signing you in…" : ""}</p>
					</div>
				)}
				{state.status === "retry" && (
					<div role="alert" className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">☃️</p>
						<h1 id="verify-heading">Nearly there</h1>
						<p className="card-lead">{state.message} Your link still works for a few minutes.</p>
						<button type="button" className="btn btn-primary btn-lg" onClick={() => {
							setState({ status: "checking" });
							loadPreview();
						}}>Try again</button>
					</div>
				)}
				{state.status === "invalid" && (
					<div role="alert" className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">🎁</p>
						<h1 id="verify-heading">That link has expired</h1>
						<p className="card-lead">{state.message}</p>
						<Link to="/sign-in" className="btn btn-primary">Get a new sign-in link</Link>
					</div>
				)}
			</section>
		</div>
	);
}
