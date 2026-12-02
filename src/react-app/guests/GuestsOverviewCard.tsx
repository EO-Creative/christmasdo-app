import { Link } from "../components/Link";
import { usePartyContext } from "../party/party-context";
import { rsvpIcons, useGuestList } from "./guests-api";
import "./guests.css";

/** "At a glance": coming / maybe / waiting, your own RSVP and a call to action. */
export function GuestsOverviewCard() {
	const { tabHref } = usePartyContext();
	const { state } = useGuestList();

	if (state.status === "loading") return <p className="glance-muted" role="status">Counting heads…</p>;
	if (state.status === "error") return <p className="glance-muted">{state.message}</p>;

	const { summary, guests } = state.data;
	const me = guests.find((guest) => guest.isMe);
	return (
		<div className="guests-glance">
			<p className="guests-glance-line">
				<strong>{summary.headcount} coming</strong> · {summary.counts.maybe} maybe · {summary.counts.pending} waiting
			</p>
			{me && (me.rsvp === "pending" ? (
				<div className="glance-empty">
					<p>You haven’t replied yet. Let the organiser know if you can make it.</p>
					<Link to={tabHref("guests")} className="btn btn-festive btn-sm">RSVP now</Link>
				</div>
			) : (
				<div className="cluster">
					<span className="glance-muted"><span aria-hidden="true">{rsvpIcons[me.rsvp]}</span> You said {me.rsvp === "yes" ? "yes" : me.rsvp === "maybe" ? "maybe" : "you can’t make it"}</span>
					<Link to={tabHref("guests")} className="btn btn-secondary btn-sm">Change RSVP</Link>
				</div>
			))}
		</div>
	);
}
