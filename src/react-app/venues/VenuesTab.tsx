import { useState } from "react";
import { usePartyContext } from "../party/party-context";
import { VenueFinder } from "./VenueFinder";

/** Party tab: the venue finder bound to the party's shared (active) search. */
export function VenuesTab() {
	const { party, partyId, members, refresh } = usePartyContext();
	// The search this finder instance shows. Changes when this browser saves a new search, or when the
	// user chooses to load a newer search someone else started.
	const [shownSearchId, setShownSearchId] = useState(party.activeSearchId ?? "");
	const [finderKey, setFinderKey] = useState(0);
	const newerSearch = party.activeSearchId && party.activeSearchId !== shownSearchId ? party.activeSearchId : undefined;

	return (
		<div className="venues-tab">
			{newerSearch && (
				<div className="alert alert-info" role="status">
					<span>Someone in the party started a new venue search.</span>
					<button type="button" className="btn btn-secondary btn-sm" onClick={() => {
						setShownSearchId(newerSearch);
						setFinderKey((key) => key + 1);
					}}>Show the latest shortlist</button>
				</div>
			)}
			<VenueFinder
				key={finderKey}
				partyId={partyId}
				initialSearchId={shownSearchId || undefined}
				defaultLocation={party.areaLabel ? { label: party.areaLabel, lat: party.areaLat, lon: party.areaLon } : null}
				defaultGroupSize={members.length >= 2 ? members.length : undefined}
				onSearchSaved={(searchId) => {
					setShownSearchId(searchId);
					void refresh();
				}}
			/>
		</div>
	);
}
