import { useId, useState, type FormEvent } from "react";
import { SANTA_MIN_PARTICIPANTS, SANTA_MIN_PARTNERS, SANTA_NOTES_MAX, type SantaStateDto } from "../../shared/secret-santa.ts";
import { errorMessage } from "../lib/api";
import { currencySymbol, formatShortDate, parseMoneyToPence, penceToInput } from "../lib/format";
import type { PartyApiInit } from "../party/party-context";
import { usePartyContext } from "../party/party-context";

interface SantaOrganiserProps {
	state: SantaStateDto;
	mutate: (path: string, init: PartyApiInit) => Promise<SantaStateDto>;
}

/** Organiser tools: settings, exclusions, draw / progress / reset. Never shows who drew whom. */
export function SantaOrganiser({ state, mutate }: SantaOrganiserProps) {
	const id = useId();
	return (
		<section className="santa-organiser" aria-labelledby={`${id}-heading`}>
			<div className="santa-organiser-title">
				<h2 id={`${id}-heading`} className="section-title">Organiser tools</h2>
				<span className="pill pill-gold">Only you see this</span>
			</div>
			<div className="santa-organiser-grid">
				<DrawCard state={state} mutate={mutate} />
				<SettingsCard state={state} mutate={mutate} />
				<ExclusionsCard state={state} mutate={mutate} />
			</div>
		</section>
	);
}

function DrawCard({ state, mutate }: SantaOrganiserProps) {
	const id = useId();
	const [confirming, setConfirming] = useState<"draw" | "reset" | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const count = state.participants.length;
	const drawn = state.settings.status === "drawn";
	const withoutWishlist = state.participants.filter((participant) => !participant.hasWishlist).length;

	const run = async (action: "draw" | "reset") => {
		setBusy(true);
		setError("");
		setStatus("");
		try {
			await mutate(`/${action}`, { method: "POST" });
			setStatus(action === "draw" ? "Names drawn! Everyone can now unwrap their match." : "Draw reset. Joining is open again.");
			setConfirming(null);
		} catch (caught) {
			setError(errorMessage(caught, action === "draw" ? "Could not draw names." : "Could not reset the draw."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<article className="card santa-draw-card" aria-labelledby={`${id}-heading`}>
			<h3 id={`${id}-heading`}>{drawn ? "Who’s opened their match" : "Draw names"}</h3>
			{drawn && state.progress ? (
				<>
					<p className="santa-progress-label">
						<strong>{state.progress.revealedCount} of {state.progress.total}</strong> have opened their match
					</p>
					<div className="santa-meter" role="progressbar" aria-label="Matches opened"
						aria-valuemin={0} aria-valuemax={state.progress.total} aria-valuenow={state.progress.revealedCount}>
						<span style={{ width: `${state.progress.total ? (state.progress.revealedCount / state.progress.total) * 100 : 0}%` }} />
					</div>
					{state.progress.notRevealed === null ? null : state.progress.notRevealed.length > 0 ? (
						<p className="santa-muted">Still wrapped: {state.progress.notRevealed.map((person) => person.name).join(", ")}. Give them a friendly nudge.</p>
					) : <p className="santa-muted">Everyone’s opened theirs. 🎉</p>}
					{state.drawBroken && (
						<p className="alert alert-error">This draw no longer covers everyone, so at least one person has no match. Reset and redraw to fix it.</p>
					)}
					<p className="santa-muted">For privacy, nobody (not even you) can see the full list of who’s buying for whom.</p>
				</>
			) : (
				<>
					<p className="card-lead">
						{count < SANTA_MIN_PARTICIPANTS
							? `You need at least ${SANTA_MIN_PARTICIPANTS} people to draw. ${count} ${count === 1 ? "is" : "are"} in so far.`
							: `${count} people are in. When you draw, everyone gets one match and joining closes.`}
						{count >= SANTA_MIN_PARTICIPANTS && withoutWishlist > 0 && ` ${withoutWishlist} still ${withoutWishlist === 1 ? "hasn’t" : "haven’t"} written a wishlist (they can add one after).`}
					</p>
				</>
			)}

			{confirming ? (
				<div className="santa-confirm" role="group" aria-labelledby={`${id}-confirm`}>
					<p id={`${id}-confirm`}>
						{confirming === "draw"
							? `Draw names for ${count} people? Joining, leaving and exclusions lock until you reset. Everyone will see how many times names have been drawn.`
							: "Reset the draw? Every match is deleted and everyone will need to open a new one after you redraw."}
					</p>
					<div className="cluster">
						<button type="button" className={confirming === "draw" ? "btn btn-festive" : "btn btn-danger"} disabled={busy} onClick={() => run(confirming)}>
							{busy ? "Working…" : confirming === "draw" ? "Yes, draw names" : "Yes, reset"}
						</button>
						<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setConfirming(null)}>Cancel</button>
					</div>
				</div>
			) : drawn ? (
				<button type="button" className="btn btn-secondary" onClick={() => { setConfirming("reset"); setStatus(""); }}>Reset draw…</button>
			) : (
				<button type="button" className="btn btn-festive btn-lg" disabled={count < SANTA_MIN_PARTICIPANTS} onClick={() => { setConfirming("draw"); setStatus(""); }}>
					<span aria-hidden="true">🎩</span> Draw names…
				</button>
			)}
			<p className="field-error" role="alert">{error}</p>
			<p className="santa-status" role="status" aria-live="polite">{status}</p>
		</article>
	);
}

function SettingsCard({ state, mutate }: SantaOrganiserProps) {
	const { party } = usePartyContext();
	const id = useId();
	const [limit, setLimit] = useState(penceToInput(state.settings.spendLimitPence));
	const [date, setDate] = useState(state.settings.exchangeDate ?? "");
	const [notes, setNotes] = useState(state.settings.notes ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		setStatus("");
		const spendLimitPence = parseMoneyToPence(limit);
		if (spendLimitPence === undefined || (spendLimitPence !== null && spendLimitPence > 100_000)) {
			setError("Enter a spend limit up to 1,000, e.g. 15 or 12.50.");
			return;
		}
		setBusy(true);
		try {
			await mutate("/settings", { method: "PUT", json: { spendLimitPence, exchangeDate: date || null, notes: notes.trim() || null } });
			setStatus("Saved.");
		} catch (caught) {
			setError(errorMessage(caught, "Could not save the settings."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<article className="card" aria-labelledby={`${id}-heading`}>
			<h3 id={`${id}-heading`}>The rules</h3>
			<p className="card-lead">Everyone sees these, and they appear beside each person’s match.</p>
			<form onSubmit={submit}>
				<div className="form-grid">
					<div className="field">
						<label htmlFor={`${id}-limit`}>Spend limit <span className="optional">(optional)</span></label>
						<div className="input-affix">
							<span aria-hidden="true">{currencySymbol(party.currency)}</span>
							<input id={`${id}-limit`} className="input" inputMode="decimal" value={limit} maxLength={10}
								onChange={(event) => setLimit(event.target.value)} placeholder="15" />
						</div>
					</div>
					<div className="field">
						<label htmlFor={`${id}-date`}>Gift swap date <span className="optional">(optional)</span></label>
						<input id={`${id}-date`} className="input" type="date" value={date} min="2000-01-01" max="2100-12-31"
							onChange={(event) => setDate(event.target.value)} aria-describedby={party.eventDate ? `${id}-date-hint` : undefined} />
						{party.eventDate && (
							<p className="field-hint" id={`${id}-date-hint`}>
								{date && date !== party.eventDate ? (
									<>Party day is {formatShortDate(party.eventDate)}.{" "}
										<button type="button" className="santa-link-button" onClick={() => setDate(party.eventDate ?? "")}>Use the party date</button></>
								) : date ? "Swapping on the party day." : `Leave blank to swap at the party (${formatShortDate(party.eventDate)}).`}
							</p>
						)}
					</div>
				</div>
				<div className="field">
					<label htmlFor={`${id}-notes`}>Notes <span className="optional">(optional)</span></label>
					<textarea id={`${id}-notes`} className="input" rows={3} value={notes} maxLength={SANTA_NOTES_MAX}
						onChange={(event) => setNotes(event.target.value)} placeholder="Bring gifts wrapped and labelled to the party." />
					<p className="field-hint">{notes.length}/{SANTA_NOTES_MAX}</p>
				</div>
				<p className="field-error" role="alert">{error}</p>
				<div className="cluster">
					<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save rules"}</button>
					<p className="santa-status" role="status" aria-live="polite">{status}</p>
				</div>
			</form>
		</article>
	);
}

function ExclusionsCard({ state, mutate }: SantaOrganiserProps) {
	const { members } = usePartyContext();
	const id = useId();
	const [first, setFirst] = useState("");
	const [second, setSecond] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const drawn = state.settings.status === "drawn";
	const exclusions = state.exclusions;
	const nameOf = (memberId: string) => members.find((member) => member.id === memberId)?.name ?? "Someone";
	// Only people taking part can be drawn, so only they can be kept apart.
	const options = state.participants.map((participant) => ({ id: participant.memberId, name: participant.name }));

	const add = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		if (!first || !second || first === second) {
			setError("Choose two different people.");
			return;
		}
		setBusy(true);
		try {
			await mutate("/exclusions", { method: "POST", json: { memberA: first, memberB: second } });
			setFirst("");
			setSecond("");
		} catch (caught) {
			setError(errorMessage(caught, "Could not add that pair."));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (memberA: string, memberB: string) => {
		setError("");
		setBusy(true);
		try {
			await mutate(`/exclusions/${memberA}/${memberB}`, { method: "DELETE" });
		} catch (caught) {
			setError(errorMessage(caught, "Could not remove that pair."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<article className="card" aria-labelledby={`${id}-heading`}>
			<h3 id={`${id}-heading`}>Keep apart</h3>
			<p className="card-lead">Couples, housemates, or anyone who’d rather not buy for each other. Works both ways. Everyone can see these rules, and each person must keep at least {SANTA_MIN_PARTNERS} people they could draw, so matches stay secret.</p>
			{exclusions.length > 0 ? (
				<ul className="santa-pairs">
					{exclusions.map((pair) => (
						<li key={`${pair.memberA}-${pair.memberB}`}>
							<span>{nameOf(pair.memberA)} <span aria-hidden="true">⇎</span><span className="visually-hidden">and</span> {nameOf(pair.memberB)}</span>
							{!drawn && (
								<button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => remove(pair.memberA, pair.memberB)}
									aria-label={`Allow ${nameOf(pair.memberA)} and ${nameOf(pair.memberB)} to be paired`}>Remove</button>
							)}
						</li>
					))}
				</ul>
			) : <p className="santa-muted">No pairs yet. Anyone can draw anyone.</p>}
			{drawn ? <p className="field-hint">Reset the draw to change these.</p> : options.length < 2 ? (
				<p className="field-hint">Once at least two people have joined, you can pick pairs to keep apart.</p>
			) : (
				<form className="santa-pair-form" onSubmit={add}>
					<div className="field">
						<label htmlFor={`${id}-a`}>Person</label>
						<select id={`${id}-a`} className="input" value={first} onChange={(event) => setFirst(event.target.value)}>
							<option value="">Choose…</option>
							{options.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
						</select>
					</div>
					<div className="field">
						<label htmlFor={`${id}-b`}>Shouldn’t draw</label>
						<select id={`${id}-b`} className="input" value={second} onChange={(event) => setSecond(event.target.value)}>
							<option value="">Choose…</option>
							{options.filter((member) => member.id !== first).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
						</select>
					</div>
					<button type="submit" className="btn btn-secondary" disabled={busy || !first || !second}>Add pair</button>
				</form>
			)}
			<p className="field-error" role="alert">{error}</p>
		</article>
	);
}
