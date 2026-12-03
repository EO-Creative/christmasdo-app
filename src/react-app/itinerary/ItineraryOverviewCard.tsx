import { Link } from "../components/Link";
import { effectiveEndOffset, kindEmoji, scheduleItems } from "../../shared/itinerary.ts";
import { parseIsoDate } from "../lib/format";
import { useNow } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import { calendarLinks, useActiveSearch, useItinerary } from "./itinerary-data";
import "./itinerary.css";

/** "At a glance": the next three stops of the night and a calendar link. */
export function ItineraryOverviewCard() {
	const { party, partyId, api, browserId, tabHref, isAdmin } = usePartyContext();
	const { state } = useItinerary(api, partyId);
	const now = useNow();
	// Only needed for the empty state: is there a shortlist (and votes) to build the plan from yet?
	const planEmpty = state.status === "ready" && state.data.length === 0;
	const search = useActiveSearch(api, planEmpty ? party.activeSearchId : null, browserId);

	if (state.status === "loading") return <p className="glance-muted" role="status">Loading the plan…</p>;
	if (state.status === "error") return <p className="glance-muted" role="alert">{state.message}</p>;

	const items = state.data;
	const links = calendarLinks(party, items);
	if (items.length === 0) {
		if (search.status === "loading") return <p className="glance-muted" role="status">Loading the plan…</p>;
		const shortlist = search.status === "ready" ? search.data.shortlist : [];
		const hasVotes = shortlist.some((entry) => Object.values(entry.votes).some((count) => count > 0));
		let text: string;
		let action: { label: string; tab: string };
		if (search.status === "error") {
			text = "No plan yet.";
			action = isAdmin ? { label: "Open the plan", tab: "plan" } : { label: "Vote on venues", tab: "venues" };
		} else if (shortlist.length === 0) {
			text = isAdmin
				? "No plan yet. Pick venues first: shortlist a few, let everyone vote, then build the plan from the winners."
				: "No plan yet. Pick venues first: once there’s a shortlist and votes, the organiser builds the plan.";
			action = { label: party.activeSearchId ? "Shortlist venues" : "Find venues", tab: "venues" };
		} else if (!hasVotes) {
			text = isAdmin
				? "No plan yet. Get everyone voting on the shortlist, then build the plan from the vote."
				: "No plan yet. Vote on the shortlist and the organiser will build the plan from it.";
			action = { label: "Vote on venues", tab: "venues" };
		} else {
			text = isAdmin ? "No plan yet. Build it from the vote." : "No plan yet. The organiser will build it from the vote.";
			action = isAdmin ? { label: "Build the plan", tab: "plan" } : { label: "Vote on venues", tab: "venues" };
		}
		return (
			<div className="glance-empty">
				<p>{text}</p>
				<Link to={tabHref(action.tab)} className="btn btn-primary btn-sm">{action.label}</Link>
			</div>
		);
	}

	// Once the night is under way, skip stops that have finished.
	const scheduled = scheduleItems(items, party.startTime);
	const midnight = party.eventDate ? parseIsoDate(party.eventDate) : undefined;
	const upcoming = midnight
		? scheduled.filter((_, index) => midnight.getTime() + effectiveEndOffset(scheduled, index) * 60_000 > now.getTime())
		: scheduled;
	const shown = (upcoming.length ? upcoming : scheduled).slice(0, 3);

	return (
		<div className="itinerary-glance">
			<ul className="glance-list itinerary-glance-list">
				{shown.map(({ item, dayOffset }) => (
					<li key={item.id}>
						<span className="itinerary-glance-time">{item.startTime}{dayOffset > 0 && <span className="visually-hidden"> (after midnight)</span>}</span>
						<span aria-hidden="true">{kindEmoji[item.kind]}</span>
						<span className="itinerary-glance-title">{item.title}</span>
					</li>
				))}
			</ul>
			{items.length > shown.length && <p className="glance-muted">+ {items.length - shown.length} more</p>}
			{links ? (
				<a className="btn btn-secondary btn-sm itinerary-glance-calendar" href={links.download} download>
					<span aria-hidden="true">📅</span> Add to calendar
				</a>
			) : <p className="glance-muted">Calendar links appear once the party has a date.</p>}
		</div>
	);
}
