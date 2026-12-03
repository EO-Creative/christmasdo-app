import { Link } from "../components/Link";
import { initials } from "../lib/format";
import { signInHref } from "./auth-api";
import { useAuth } from "./auth-context";
import "./auth.css";

/** Header control: "Sign in" when signed out, the account's initials (→ /account) when signed in. */
export function AccountMenu() {
	const { user } = useAuth();
	if (user === undefined) return <span className="account-menu-placeholder" aria-hidden="true" />;
	if (user === null) {
		const here = window.location.pathname;
		// The verify and sign-in pages are themselves the sign-in step: no competing header button.
		if (here.startsWith("/auth/") || here === "/sign-in") return <span className="account-menu-placeholder" aria-hidden="true" />;
		const target = signInHref();
		return <Link to={target} className="btn btn-secondary btn-sm account-menu-signin">Sign in</Link>;
	}
	const label = user.displayName ?? user.email;
	return (
		<Link to="/account" className="account-menu" aria-label={`Your account (${label})`} title={label}>
			<span className="avatar" aria-hidden="true">{initials(user.displayName ?? user.email.split("@")[0])}</span>
		</Link>
	);
}
