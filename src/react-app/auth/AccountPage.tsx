import { useId, useState, type FormEvent } from "react";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { formatShortDate } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import { navigate } from "../lib/router";
import { partyTabHref } from "../party/links";
import { deleteAccountRequest, updateProfile, type AccountParty } from "./auth-api";
import { useAuth } from "./auth-context";
import { SignInForm } from "./SignInForm";
import "./auth.css";

/** `/account` — the signed-in account: profile, parties, sessions and deletion. */
export function AccountPage() {
	useDocumentTitle("Your account · Christmas Do");
	const { user } = useAuth();

	if (user === undefined) {
		return <div className="page"><p className="loading-card" role="status">Checking who you are…</p></div>;
	}
	if (user === null) {
		return (
			<div className="page auth-page">
				<section className="card auth-card">
					<SignInForm heading="Sign in to see your account" returnTo="/account" />
				</section>
			</div>
		);
	}
	return (
		<div className="page account-page">
			<header className="account-header">
				<p className="eyebrow">Your account</p>
				<h1>{user.displayName ?? "Hello there"}</h1>
				<p className="account-email">Signed in as <strong className="auth-email">{user.email}</strong></p>
			</header>
			<div className="account-grid">
				<PartiesCard />
				<div className="stack">
					<ProfileCard />
					<section className="card" aria-labelledby="account-venues-heading">
						<h2 id="account-venues-heading">Run a venue?</h2>
						<p className="card-lead">Claim your venue and add a profile that office party planners see in search.</p>
						<Link to="/business" className="btn btn-secondary btn-sm">For venues</Link>
					</section>
					<SessionsCard />
					<DeleteAccountCard />
				</div>
			</div>
		</div>
	);
}

function PartyList({ parties }: { parties: AccountParty[] }) {
	return (
		<ul className="account-parties">
			{parties.map((party) => (
				<li key={party.id}>
					<Link to={partyTabHref(party.id, "overview")} className="account-party-link">
						<span className="account-party-name">{party.name}</span>
						<span className="account-party-meta">
							{party.eventDate ? formatShortDate(party.eventDate) : "Date to be decided"}
							{party.memberName && party.role === "guest" ? ` · as ${party.memberName}` : ""}
						</span>
					</Link>
				</li>
			))}
		</ul>
	);
}

function PartiesCard() {
	const { parties } = useAuth();
	const organised = parties.filter((party) => party.role === "organiser");
	const joined = parties.filter((party) => party.role === "guest");
	return (
		<section className="card" aria-labelledby="account-parties-heading">
			<div className="card-header">
				<h2 id="account-parties-heading">Your parties</h2>
				<Link to="/" className="btn btn-secondary btn-sm">Start a party</Link>
			</div>
			{parties.length === 0 && (
				<div className="empty-state account-empty">
					<p className="empty-state-icon" aria-hidden="true">🎄</p>
					<p>No parties yet. Start one, or open an invite link and add your email there.</p>
				</div>
			)}
			{organised.length > 0 && (
				<>
					<h3 className="account-subheading"><span aria-hidden="true">⭐ </span>Organising</h3>
					<PartyList parties={organised} />
				</>
			)}
			{joined.length > 0 && (
				<>
					<h3 className="account-subheading"><span aria-hidden="true">🎉 </span>Joined</h3>
					<PartyList parties={joined} />
				</>
			)}
		</section>
	);
}

function ProfileCard() {
	const { user, setUser, refresh } = useAuth();
	const id = useId();
	const [name, setName] = useState(user?.displayName ?? "");
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setBusy(true);
		setStatus("");
		setError("");
		try {
			const { user: updated } = await updateProfile(name.trim() || null);
			setUser(updated);
			void refresh();
			setStatus("Saved.");
		} catch (caught) {
			setError(errorMessage(caught, "Could not save your name."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<form className="card" onSubmit={save} aria-labelledby={`${id}-heading`}>
			<h2 id={`${id}-heading`}>Your name</h2>
			<div className="field">
				<label htmlFor={`${id}-name`}>Display name <span className="optional">(optional)</span></label>
				<input id={`${id}-name`} className="input" value={name} maxLength={60} autoComplete="name"
					onChange={(event) => setName(event.target.value)} aria-describedby={`${id}-hint`} />
				<p className="field-hint" id={`${id}-hint`}>Shown on this page. Each party keeps the name you joined it with.</p>
			</div>
			<button type="submit" className="btn btn-primary" disabled={busy || name.trim() === (user?.displayName ?? "")}>
				{busy ? "Saving…" : "Save"}
			</button>
			<p className="field-hint" role="status" aria-live="polite">{status}</p>
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</form>
	);
}

function SessionsCard() {
	const { signOut } = useAuth();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const run = async (everywhere: boolean) => {
		setBusy(true);
		setError("");
		try {
			await signOut(everywhere);
			navigate("/");
		} catch (caught) {
			setError(errorMessage(caught, "Could not sign out. Please try again."));
			setBusy(false);
		}
	};
	return (
		<section className="card" aria-labelledby="account-sessions-heading">
			<h2 id="account-sessions-heading">Signing out</h2>
			<p className="card-lead">
				This device will forget your parties until you sign in again. “Everywhere” also signs out every other phone,
				laptop and browser where you’ve opened a sign-in link.
			</p>
			<div className="cluster">
				<button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run(false)}>Sign out</button>
				<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void run(true)}>Sign out everywhere</button>
			</div>
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</section>
	);
}

function DeleteAccountCard() {
	const { parties, setUser } = useAuth();
	const id = useId();
	const [confirmText, setConfirmText] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const organising = parties.filter((party) => party.role === "organiser").length;

	const remove = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await deleteAccountRequest();
			setUser(null);
			navigate("/");
		} catch (caught) {
			setError(errorMessage(caught, "Could not delete your account."));
			setBusy(false);
		}
	};

	return (
		<form className="card danger-zone" onSubmit={remove} aria-labelledby={`${id}-heading`}>
			<h2 id={`${id}-heading`}>Delete account</h2>
			{organising > 0 ? (
				<p className="card-lead">
					You organise {organising === 1 ? "a party" : `${organising} parties`}. Delete {organising === 1 ? "it" : "them"} first
					(Overview → Danger zone), then come back here.
				</p>
			) : (
				<>
					<p className="card-lead">
						Your email and sign-ins are removed. You stay in the parties you joined under the same name, but other
						devices will no longer recognise you. Any venue listings you pay for are cancelled straight away.
					</p>
					<div className="field">
						<label htmlFor={`${id}-confirm`}>Type <strong>delete</strong> to confirm</label>
						<input id={`${id}-confirm`} className="input" value={confirmText} autoComplete="off" autoCapitalize="none"
							onChange={(event) => setConfirmText(event.target.value)} />
					</div>
					<button type="submit" className="btn btn-danger" disabled={busy || confirmText.trim().toLowerCase() !== "delete"}>
						{busy ? "Deleting…" : "Delete my account"}
					</button>
				</>
			)}
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</form>
	);
}
