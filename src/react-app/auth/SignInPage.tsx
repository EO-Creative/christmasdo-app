import { useEffect } from "react";
import { Link } from "../components/Link";
import { useDocumentTitle } from "../lib/hooks";
import { navigate } from "../lib/router";
import { safeReturnPath } from "./auth-api";
import { useAuth } from "./auth-context";
import { SignInForm } from "./SignInForm";
import "./auth.css";

/** `/sign-in?returnTo=/p/…` — standalone sign-in (header link, party prompts). */
export function SignInPage() {
	useDocumentTitle("Sign in · Christmas Do");
	const { user } = useAuth();
	const returnTo = safeReturnPath(new URLSearchParams(window.location.search).get("returnTo"), "/account");

	useEffect(() => {
		if (user) navigate(returnTo, { replace: true });
	}, [user, returnTo]);

	return (
		<div className="page auth-page">
			<section className="card auth-card">
				<p className="eyebrow">Christmas Do account</p>
				<SignInForm
					heading="Sign in"
					returnTo={returnTo}
					lead="Organisers sign in to create and run parties. Guests can sign in to use their parties on any device — it’s optional."
				/>
			</section>
			<p className="auth-footnote">Just joining a party? You don’t need an account — open the invite link. <Link to="/">Back to Christmas Do</Link></p>
		</div>
	);
}
