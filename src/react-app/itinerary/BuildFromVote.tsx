import { useId, useMemo, useState } from "react";
import {
	DEFAULT_START_TIME, durationMinutes, formatDuration, isTime, kindEmoji, pickTopVoted, proposeFromPicks,
	type ItineraryItemInput,
} from "../../shared/itinerary.ts";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import type { SharedSearchResponse } from "../venues/types";
import { venueTypeLabels } from "../venues/venue-helpers";

interface BuildFromVoteProps {
	search: { status: "none" | "loading" } | { status: "error"; message: string } | { status: "ready"; data: SharedSearchResponse };
	partyStart: string | null;
	existingCount: number;
	venuesHref: string;
	onSave: (items: ItineraryItemInput[]) => Promise<void>;
	onClose: () => void;
}

/** Organiser preview: top-voted venue per category, chained from the start time, then saved as the plan. */
export function BuildFromVote({ search, partyStart, existingCount, venuesHref, onSave, onClose }: BuildFromVoteProps) {
	const id = useId();
	const [start, setStart] = useState(partyStart && isTime(partyStart) ? partyStart : DEFAULT_START_TIME);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const picks = useMemo(() => search.status === "ready" ? pickTopVoted(search.data.snapshot, search.data.shortlist) : [], [search]);
	const proposal = useMemo(() => proposeFromPicks(picks, isTime(start) ? start : DEFAULT_START_TIME), [picks, start]);

	const save = async () => {
		if (existingCount > 0 && !window.confirm(`Replace the current plan (${existingCount} ${existingCount === 1 ? "item" : "items"}) with this one?`)) return;
		setBusy(true);
		setError("");
		try {
			await onSave(proposal);
		} catch (caught) {
			setError(errorMessage(caught, "Could not save the plan."));
			setBusy(false);
		}
	};

	let body;
	if (search.status === "none") {
		body = <p>There’s no shared venue search yet. Find venues, shortlist a few and get everyone voting first.</p>;
	} else if (search.status === "loading") {
		body = <p role="status">Counting the votes…</p>;
	} else if (search.status === "error") {
		body = <p role="alert">{search.message}</p>;
	} else if (picks.length === 0) {
		body = <p>Nothing has been shortlisted yet. Shortlist venues and vote, then come back to build the plan.</p>;
	} else {
		body = (
			<>
				<div className="field itinerary-build-start">
					<label htmlFor={`${id}-start`}>Start the night at</label>
					<input id={`${id}-start`} type="time" value={start} onChange={(event) => setStart(event.target.value)} />
				</div>
				<ol className="itinerary-build-list" aria-label="Proposed plan">
					{proposal.map((item, index) => (
						<li key={item.venueId ?? index}>
							<span className="itinerary-build-time">
								{item.startTime}{item.endTime ? `–${item.endTime}` : " onwards"}
							</span>
							<span className="itinerary-build-title">
								<span aria-hidden="true">{kindEmoji[item.kind]} </span>{item.title}
							</span>
							<span className="itinerary-build-meta">
								{venueTypeLabels[picks[index].category]} winner · {picks[index].votes} {picks[index].votes === 1 ? "vote" : "votes"}
								{picks[index].votes === 0 && " (first shortlisted)"}
								{item.endTime && ` · ${formatDuration(durationMinutes(item.startTime, item.endTime))}`}
							</span>
						</li>
					))}
				</ol>
				<p className="field-hint">You can tweak times, add a meeting point or a taxi home after saving.</p>
			</>
		);
	}

	const ready = search.status === "ready" && picks.length > 0;
	return (
		<section className="card itinerary-build" aria-labelledby={`${id}-heading`}>
			<div className="card-header">
				<h2 id={`${id}-heading`} tabIndex={-1} data-autofocus><span aria-hidden="true">🗳️ </span>Build from the vote</h2>
			</div>
			<div className="itinerary-build-body">{body}</div>
			<p className="field-error" role="alert">{error}</p>
			<div className="cluster">
				{ready ? (
					<button type="button" className="btn btn-festive" onClick={save} disabled={busy}>{busy ? "Saving…" : existingCount ? "Replace the plan" : "Save this plan"}</button>
				) : search.status !== "loading" && <Link to={venuesHref} className="btn btn-primary">Go to Venues</Link>}
				<button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
			</div>
		</section>
	);
}
