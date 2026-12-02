import { useEffect, useState } from "react";
import type { VenueType } from "../../shared/search-intent.ts";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import { venueTypeLabels } from "./venue-helpers";
import type { SharedSearchResponse } from "./types";

interface Leader {
	type: VenueType;
	name: string;
	votes: number;
}

/** "At a glance" summary of the party's shared venue shortlist: count and current leader per category. */
export function VenuesOverviewCard() {
	const { party, api, browserId, tabHref } = usePartyContext();
	const searchId = party.activeSearchId;
	const [state, setState] = useState<{ searchId: string; data?: SharedSearchResponse; error?: string }>();

	useEffect(() => {
		if (!searchId) return;
		let active = true;
		api<SharedSearchResponse>(`/api/searches/${encodeURIComponent(searchId)}?voterId=${encodeURIComponent(browserId)}`)
			.then((data) => { if (active) setState({ searchId, data }); })
			.catch((caught) => { if (active) setState({ searchId, error: errorMessage(caught, "Could not load the shortlist.") }); });
		return () => {
			active = false;
		};
	}, [api, browserId, searchId]);

	if (!searchId) {
		return (
			<div className="glance-empty">
				<p>No venue search yet. Search for activities, food and drinks, then shortlist and vote together.</p>
				<Link to={tabHref("venues")} className="btn btn-primary btn-sm">Find venues</Link>
			</div>
		);
	}
	if (state?.searchId !== searchId) return <p className="glance-muted" role="status">Loading the shortlist…</p>;
	if (state.error || !state.data) return <p className="glance-muted">{state.error}</p>;

	const { snapshot, shortlist } = state.data;
	const leaders = snapshot.types.flatMap((type): Leader[] => {
		const best = shortlist
			.filter((item) => snapshot.results[type].some((venue) => venue.id === item.venueId))
			.sort((first, second) => second.votes[type] - first.votes[type] || first.addedAt - second.addedAt)[0];
		const venue = best && snapshot.results[type].find((candidate) => candidate.id === best.venueId);
		return venue ? [{ type, name: venue.tags.name ?? "Unnamed venue", votes: best.votes[type] }] : [];
	});

	return (
		<div className="glance-venues">
			<div className="stat-row">
				<div className="stat">
					<span className="stat-value">{shortlist.length}</span>
					<span className="stat-label">shortlisted</span>
				</div>
				<div className="stat">
					<span className="stat-value">{shortlist.reduce((total, item) => total + Object.values(item.votes).reduce((sum, count) => sum + count, 0), 0)}</span>
					<span className="stat-label">votes</span>
				</div>
			</div>
			<p className="glance-muted">Near {snapshot.location.label}</p>
			{leaders.length > 0 ? (
				<ul className="glance-list">
					{leaders.map((leader) => (
						<li key={leader.type}>
							<span className="pill">{venueTypeLabels[leader.type]}</span>
							<span>{leader.name}</span>
							<span className="glance-muted">{leader.votes} {leader.votes === 1 ? "vote" : "votes"}</span>
						</li>
					))}
				</ul>
			) : <p className="glance-muted">Nothing shortlisted yet. Open Venues to add favourites.</p>}
		</div>
	);
}
