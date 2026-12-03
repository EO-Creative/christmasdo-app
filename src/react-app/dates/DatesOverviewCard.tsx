import { useEffect, useState } from "react";
import { deadlineCountdown, type DatePollView } from "../../shared/date-poll.ts";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { formatShortDate } from "../lib/format";
import { useNow } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import { datesPath } from "./date-poll-client";
import "./dates.css";

/** "At a glance": poll progress and best date so far, or the locked-in date. */
export function DatesOverviewCard() {
	const { partyId, api, isAdmin, tabHref, party } = usePartyContext();
	const now = useNow();
	const [state, setState] = useState<{ view?: DatePollView; error?: string }>({});

	// Re-fetches when the party date changes (e.g. after a lock-in).
	useEffect(() => {
		let active = true;
		api<DatePollView>(datesPath(partyId))
			.then((view) => { if (active) setState({ view }); })
			.catch((caught) => { if (active) setState({ error: errorMessage(caught, "Could not load the date poll.") }); });
		return () => {
			active = false;
		};
	},[api, partyId, party.eventDate]);

	const { view, error } = state;
	if (error) return <p className="glance-muted">{error}</p>;
	if (!view) return <p className="glance-muted" role="status">Checking the calendar…</p>;

	const chosen = view.options.find((option) => option.id === view.poll.chosenOptionId);
	if (chosen) {
		return (
			<div className="dates-glance">
				<p className="dates-glance-locked">Date locked: <strong>{formatShortDate(chosen.date)}</strong> <span aria-hidden="true">🎉</span></p>
				<p className="glance-muted">{chosen.counts.yes} can make it{chosen.counts.maybe > 0 && `, ${chosen.counts.maybe} maybe`}.</p>
			</div>
		);
	}

	if (view.options.length === 0) {
		return (
			<div className="glance-empty">
				<p>{isAdmin ? "Pick a few candidate dates and let everyone vote on what works." : "No dates suggested yet. The organiser will add some soon."}</p>
				{isAdmin && <Link to={tabHref("dates")} className="btn btn-primary btn-sm">Suggest dates</Link>}
			</div>
		);
	}

	const best = view.options.filter((option) => option.best);
	const myCount = Object.keys(view.myAnswers).length;
	const statusText = view.poll.status === "closed" ? "Poll closed" : "Poll open";

	return (
		<div className="dates-glance">
			<p>
				<strong>{statusText}</strong> · {view.respondedCount} of {view.memberCount} replied
				{best.length > 0 && <> · Best so far <strong>{formatShortDate(best[0].date)}</strong>{best.length > 1 && ` (+${best.length - 1} tied)`}</>}
			</p>
			{view.poll.status === "open" && view.poll.deadline !== null && (
				<p className="glance-muted"><span aria-hidden="true">⏳ </span>{deadlineCountdown(view.poll.deadline, now.getTime())}</p>
			)}
			{view.poll.acceptingAnswers && view.myMemberId && myCount < view.options.length && (
				<Link to={tabHref("dates")} className="btn btn-primary btn-sm">
					{myCount === 0 ? "Add your availability" : `Answer ${view.options.length - myCount} more`}
				</Link>
			)}
		</div>
	);
}
