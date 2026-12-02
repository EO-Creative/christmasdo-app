import { Link } from "../components/Link";
import { effectiveEndOffset, kindEmoji, scheduleItems } from "../../shared/itinerary.ts";
import { parseIsoDate } from "../lib/format";
import { useNow } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import { calendarLinks, useItinerary } from "./itinerary-data";
import "./itinerary.css";

/** "At a glance": the next three stops of the night and a calendar link. */
export function ItineraryOverviewCard() {
	const { party, partyId, api, tabHref, isAdmin } = usePartyContext();
	const { state } = useItinerary(api, partyId);
	const now = useNow();

	if (state.status === "loading") return <p className="glance-muted" role="status">Loading the plan…</p>;
	if (state.status === "error") return <p className="glance-muted" role="alert">{state.message}</p>;

	const items = state.data;
	const links = calendarLinks(party, items);
	if (items.length === 0) {
		return (
			<div className="glance-empty">
				<p>No plan yet — {isAdmin ? "build it from the vote" : "the organiser will build it from the vote"}.</p>
				<Link to={tabHref(isAdmin ? "plan" : "venues")} className="btn btn-primary btn-sm">{isAdmin ? "Build the plan" : "Vote on venues"}</Link>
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
