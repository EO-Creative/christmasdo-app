import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "../components/Link";
import { ApiRequestError, errorMessage } from "../lib/api";
import { useDocumentTitle } from "../lib/hooks";
import { navigate } from "../lib/router";
import { safeReturnPath, verifyMagicLink, type AuthUser } from "./auth-api";
import { useAuth } from "./auth-context";
import "./auth.css";

type VerifyState =
	| { status: "working" }
	| { status: "retry"; message: string }
	| { status: "invalid"; message: string };

let capturedToken: string | null = null;

/**
 * Reads the token and strips it from the address bar at once, so it never lingers in history or gets
 * shared by accident. Later calls (re-renders, StrictMode) return the captured token.
 */
function takeTokenFromUrl(): string | null {
	const params = new URLSearchParams(window.location.search);
	if (params.has("token")) {
		const token = params.get("token");
		capturedToken = token && /^[\w-]{43}$/.test(token) ? token : null;
		window.history.replaceState(window.history.state, "", window.location.pathname);
	}
	return capturedToken;
}

const incompleteMessage = "This sign-in link is incomplete. Open the latest email again, or ask for a new link.";

/**
 * `/auth/verify?token=…` — the link from the sign-in email. Signing in needs this page's JavaScript to
 * POST the token, so link scanners that merely fetch the URL can't use up the link.
 */
export function VerifyPage() {
	useDocumentTitle("Signing you in · Christmas Do");
	const { setUser, refresh } = useAuth();
	const [token] = useState(takeTokenFromUrl);
	const started = useRef(false);
	const [state, setState] = useState<VerifyState>(() => token ? { status: "working" } : { status: "invalid", message: incompleteMessage });

	const succeed = useCallback(({ user, returnTo }: { user: AuthUser; returnTo: string | null }) => {
		setUser(user);
		void refresh();
		navigate(safeReturnPath(returnTo), { replace: true });
	}, [refresh, setUser]);

	const fail = useCallback((caught: unknown) => {
		if (caught instanceof ApiRequestError && caught.status === 400) {
			setState({ status: "invalid", message: caught.message });
		} else {
			setState({ status: "retry", message: errorMessage(caught, "We couldn’t sign you in just now.") });
		}
	}, []);

	const inFlight = useRef(false);
	const attempt = useCallback((value: string) => {
		if (inFlight.current) return;
		inFlight.current = true;
		verifyMagicLink(value).then(succeed, fail).finally(() => {
			inFlight.current = false;
		});
	}, [succeed, fail]);

	useEffect(() => {
		if (started.current || !token) return;
		started.current = true;
		attempt(token);
	}, [token, attempt]);

	const retry = () => {
		if (!token || inFlight.current) return;
		setState({ status: "working" });
		attempt(token);
	};

	return (
		<div className="page auth-page">
			<section className="card auth-card" aria-labelledby="verify-heading">
				{state.status === "working" && (
					<div role="status" aria-live="polite" className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">🔑</p>
						<h1 id="verify-heading">Signing you in…</h1>
						<p className="card-lead">This only takes a moment.</p>
						<button type="button" className="btn btn-secondary" onClick={retry}>Continue</button>
					</div>
				)}
				{state.status === "retry" && (
					<div role="alert" className="auth-centre">
						<p className="auth-sent-icon" aria-hidden="true">☃️</p>
						<h1 id="verify-heading">Nearly there</h1>
						<p className="card-lead">{state.message} Your link still works for a few minutes.</p>
						<button type="button" className="btn btn-primary btn-lg" onClick={retry}>Continue</button>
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
