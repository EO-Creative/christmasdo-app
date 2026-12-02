import { useId, useState, type FormEvent } from "react";
import { Link } from "../components/Link";
import { LocationCombobox } from "../components/LocationCombobox";
import { errorMessage, requestJson } from "../lib/api";
import { countdownLabel, daysUntil, formatShortDate, parseMoneyToPence, toIsoDate } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import type { GeocodingResult } from "../lib/location";
import { navigate } from "../lib/router";
import { forgetParty, getBrowserId, getRecentParties, rememberParty, setAdminToken, type RecentParty } from "../lib/storage";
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
						<li><span aria-hidden="true">✨</span><div><strong>Start a party</strong> in under a minute. No sign-up.</div></li>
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

function StartPlanningForm() {
	const id = useId();
	const [partyName, setPartyName] = useState("");
	const [yourName, setYourName] = useState("");
	const [eventDate, setEventDate] = useState("");
	const [area, setArea] = useState("");
	const [selectedArea, setSelectedArea] = useState<GeocodingResult>();
	const [budget, setBudget] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const create = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		const budgetPerHeadPence = parseMoneyToPence(budget);
		if (budgetPerHeadPence === undefined) {
			setError("Enter the budget per head as an amount, e.g. 45 or 45.50.");
			return;
		}
		const areaLabel = area.trim() || null;
		const details: PartyDetailsInput & { organiserName: string } = {
			name: partyName.trim(),
			organiserName: yourName.trim(),
			eventDate: eventDate || null,
			areaLabel,
			areaLat: areaLabel && selectedArea ? selectedArea.lat : null,
			areaLon: areaLabel && selectedArea ? selectedArea.lon : null,
			budgetPerHeadPence,
		};
		setBusy(true);
		try {
			const created = await requestJson<CreatePartyResponse>("/api/parties", {
				method: "POST",
				headers: { "Content-Type": "application/json", "X-Browser-Id": getBrowserId() },
				body: JSON.stringify(details),
			});
			setAdminToken(created.party.id, created.adminToken);
			rememberParty({ id: created.party.id, name: created.party.name, eventDate: created.party.eventDate });
			navigate(partyTabHref(created.party.id, "overview"));
		} catch (caught) {
			setError(errorMessage(caught, "Could not create your party. Please try again."));
			setBusy(false);
		}
	};

	return (
		<form className="card start-card" onSubmit={create} aria-labelledby={`${id}-heading`}>
			<h2 id={`${id}-heading`}>Start planning</h2>
			<p className="card-lead">You’ll be the organiser. Everything except the names is optional and can be changed later.</p>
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
				{busy ? "Creating your party…" : "Create party"}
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
