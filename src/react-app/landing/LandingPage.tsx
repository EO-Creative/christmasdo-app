import { useId, useState, type FormEvent } from "react";
import { Link } from "../components/Link";
import { LocationCombobox } from "../components/LocationCombobox";
import { useAuth } from "../auth/auth-context";
import { SignInForm } from "../auth/SignInForm";
import { ApiRequestError, errorMessage, requestJson } from "../lib/api";
import { countdownLabel, daysUntil, formatShortDate, parseMoneyToPence, toIsoDate } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import type { GeocodingResult } from "../lib/location";
import { navigate } from "../lib/router";
import {
	forgetParty, getBrowserId, getPartyDraft, getRecentParties, rememberParty, savePartyDraft, type RecentParty,
} from "../lib/storage";
import { partyTabHref } from "../party/links";
import type { CreatePartyResponse, PartyDetailsInput } from "../party/types";
import "./landing.css";

export function LandingPage() {
	useDocumentTitle("Christmas Do — plan your office Christmas party");
	return (
		<div className="page landing">
			<section className="landing-hero" aria-labelledby="landing-title">
				<div className="landing-hero-copy">
					<p className="eyebrow">Christmas Do · for office parties</p>
					<h1 id="landing-title">Plan the best Christmas do <em>ever</em></h1>
					<p className="lead">
						One link for the whole team. Pick the date, find a venue everyone loves, and vote on the shortlist
						together — without the endless email thread.
					</p>
					<ol className="landing-steps">
						<li><span aria-hidden="true">✨</span><div><strong>Start a party</strong> in under a minute. Just your email — no password.</div></li>
						<li><span aria-hidden="true">💌</span><div><strong>Share the invite link</strong> so colleagues can join.</div></li>
						<li><span aria-hidden="true">🗳️</span><div><strong>Decide together</strong> on venues with a shared shortlist and votes.</div></li>
					</ol>
					<p className="landing-secondary">
						Just need somewhere to go? <Link to="/venues">Just find venues <span aria-hidden="true">→</span></Link>
					</p>
				</div>
				<StartPlanningForm />
			</section>
			<RecentParties />
		</div>
	);
}

type StartStep =
	/** Filling in the party details. */
	| "form"
	/** Signed out: the details are saved as a draft while the organiser asks for a sign-in link. */
	| "email"
	/** Back from the sign-in link (`/?resume=create`): one tap creates the saved draft. */
	| "confirm";

/** Whether this visit is the return from a sign-in link started by "Create party". */
function takeResumeFlag(): boolean {
	const params = new URLSearchParams(window.location.search);
	if (params.get("resume") !== "create") return false;
	params.delete("resume");
	const query = params.toString();
	window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
	return true;
}

function StartPlanningForm() {
	const id = useId();
	const { user, refresh: refreshAuth } = useAuth();
	const [initial] = useState(() => ({ draft: getPartyDraft(), resume: takeResumeFlag() }));
	const draft = initial.draft;
	const [partyName, setPartyName] = useState(draft?.partyName ?? "");
	const [yourName, setYourName] = useState(draft?.yourName ?? "");
	const [eventDate, setEventDate] = useState(draft?.eventDate ?? "");
	const [area, setArea] = useState(draft?.area ?? "");
	const [selectedArea, setSelectedArea] = useState<GeocodingResult | undefined>(() =>
		draft && draft.area && draft.areaLat !== null && draft.areaLon !== null
			? { id: "draft", label: draft.area, lat: draft.areaLat, lon: draft.areaLon }
			: undefined);
	const [budget, setBudget] = useState(draft?.budget ?? "");
	const [step, setStep] = useState<StartStep>(initial.resume && draft ? "confirm" : "form");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const details = (): (PartyDetailsInput & { organiserName: string }) | undefined => {
		const budgetPerHeadPence = parseMoneyToPence(budget);
		if (budgetPerHeadPence === undefined) {
			setError("Enter the budget per head as an amount, e.g. 45 or 45.50.");
			return undefined;
		}
		const areaLabel = area.trim() || null;
		return {
			name: partyName.trim(),
			organiserName: yourName.trim(),
			eventDate: eventDate || null,
			areaLabel,
			areaLat: areaLabel && selectedArea ? selectedArea.lat : null,
			areaLon: areaLabel && selectedArea ? selectedArea.lon : null,
			budgetPerHeadPence,
		};
	};

	const saveDraft = () => savePartyDraft({
		partyName, yourName, eventDate, area, budget,
		areaLat: area.trim() && selectedArea ? selectedArea.lat : null,
		areaLon: area.trim() && selectedArea ? selectedArea.lon : null,
	});

	const create = async () => {
		setError("");
		const body = details();
		if (!body) {
			setStep("form");
			return;
		}
		setBusy(true);
		try {
			const created = await requestJson<CreatePartyResponse>("/api/parties", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Browser-Id": getBrowserId() },
				body: JSON.stringify(body),
			});
			savePartyDraft(null);
			rememberParty({ id: created.party.id, name: created.party.name, eventDate: created.party.eventDate });
			void refreshAuth();
			navigate(partyTabHref(created.party.id, "overview"));
		} catch (caught) {
			setBusy(false);
			if (caught instanceof ApiRequestError && caught.status === 401) {
				// The session ended (or never started): keep the draft and ask for a sign-in link.
				saveDraft();
				setStep("email");
				return;
			}
			setError(errorMessage(caught, "Could not create your party. Please try again."));
		}
	};

	const submit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		if (!details()) return;
		if (user) {
			void create();
			return;
		}
		saveDraft();
		setStep("email");
	};

	if (step === "confirm" && user !== null) {
		return (
			<section className="card start-card" aria-labelledby={`${id}-heading`}>
				<p className="eyebrow">You’re signed in</p>
				<h2 id={`${id}-heading`}>Create “{partyName}”?</h2>
				<p className="card-lead">
					We saved your party while you signed in. You’ll be the organiser
					{user ? <> as <strong className="landing-account">{user.email}</strong></> : null}.
				</p>
				<ul className="landing-draft">
					<li><span aria-hidden="true">🙋 </span>{yourName}</li>
					{eventDate && <li><span aria-hidden="true">📅 </span>{formatShortDate(eventDate)}</li>}
					{area.trim() && <li><span aria-hidden="true">📍 </span>{area.trim()}</li>}
					{budget.trim() && <li><span aria-hidden="true">💷 </span>£{budget.trim()} per head</li>}
				</ul>
				<button type="button" className="btn btn-primary btn-lg btn-block" disabled={busy || user === undefined} onClick={() => void create()}>
					{busy ? "Creating your party…" : user === undefined ? "Checking your sign-in…" : "Create party"}
				</button>
				<button type="button" className="btn btn-ghost btn-block" disabled={busy} onClick={() => setStep("form")}>Edit details first</button>
				<p className="field-error" role="alert">{error}</p>
			</section>
		);
	}

	if (step === "email" && !user) {
		return (
			<section className="card start-card" aria-labelledby={`${id}-heading`}>
				<p className="eyebrow">Almost there</p>
				<h2 id={`${id}-heading`}>Confirm your email</h2>
				<p className="card-lead">
					Organisers sign in so only you can change “{partyName.trim()}”. We’ve saved your details on this device — open the
					link on this device and your party is created with one tap.
				</p>
				<SignInForm returnTo="/?resume=create" submitLabel="Email me a link to create it"
					hint="No password. We only use your email to sign you in." />
				<button type="button" className="btn btn-ghost btn-block" onClick={() => setStep("form")}>Back to the details</button>
			</section>
		);
	}

	return (
		<form className="card start-card" onSubmit={submit} aria-labelledby={`${id}-heading`}>
			<h2 id={`${id}-heading`}>Start planning</h2>
			<p className="card-lead">
				You’ll be the organiser. Everything except the names is optional and can be changed later.
				{user === null && " Next, we’ll email you a sign-in link — no password."}
			</p>
			<div className="field">
				<label htmlFor={`${id}-party`}>Party name</label>
				<input id={`${id}-party`} className="input" value={partyName} onChange={(event) => setPartyName(event.target.value)}
					maxLength={100} required placeholder="e.g. Acme Christmas Do 2026" />
			</div>
			<div className="field">
				<label htmlFor={`${id}-you`}>Your name</label>
				<input id={`${id}-you`} className="input" value={yourName} onChange={(event) => setYourName(event.target.value)}
					maxLength={60} required autoComplete="nickname" placeholder="e.g. Olivia" />
			</div>
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-date`}>Date <span className="optional">(optional)</span></label>
					<input id={`${id}-date`} className="input" type="date" value={eventDate} min={toIsoDate(new Date())} max="2100-12-31"
						onChange={(event) => setEventDate(event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-budget`}>Budget per head <span className="optional">(optional)</span></label>
					<div className="input-affix">
						<span aria-hidden="true">£</span>
						<input id={`${id}-budget`} className="input" inputMode="decimal" value={budget} onChange={(event) => setBudget(event.target.value)}
							placeholder="45" maxLength={12} />
					</div>
				</div>
			</div>
			<LocationCombobox
				id={`${id}-area`}
				label={<>Area <span className="optional">(optional)</span></>}
				value={area}
				selected={selectedArea}
				onValueChange={(text) => { setArea(text); setSelectedArea(undefined); }}
				onSelect={(place) => { setArea(place.label); setSelectedArea(place); }}
				placeholder="e.g. Leeds, UK"
			/>
			<button type="submit" className="btn btn-primary btn-lg btn-block" disabled={busy || !partyName.trim() || !yourName.trim()}>
				{busy ? "Creating your party…" : user ? "Create party" : "Continue"}
			</button>
			<p className="field-error" role="alert">{error}</p>
		</form>
	);
}

function RecentParties() {
	const [parties, setParties] = useState<RecentParty[]>(() => getRecentParties());
	const today = new Date();
	if (parties.length === 0) return null;
	return (
		<section className="recent" aria-labelledby="recent-heading">
			<h2 id="recent-heading" className="section-title">Recently viewed parties</h2>
			<ul className="recent-list">
				{parties.map((party) => {
					const days = party.eventDate ? daysUntil(party.eventDate, today) : undefined;
					return (
						<li key={party.id} className="card recent-item">
							<Link to={partyTabHref(party.id, "overview")} className="recent-link">
								<span className="recent-name">{party.name}</span>
								<span className="recent-meta">
									{party.eventDate ? `${formatShortDate(party.eventDate)} · ${countdownLabel(days ?? 0)}` : "Date to be decided"}
								</span>
							</Link>
							<button type="button" className="btn btn-ghost btn-sm" aria-label={`Forget ${party.name} on this device`}
								onClick={() => {
									forgetParty(party.id);
									setParties(getRecentParties());
								}}>
								<span aria-hidden="true">✕</span>
							</button>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
