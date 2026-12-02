import { useState } from "react";
import { useHeadcount } from "../guests/guests-api";
import { usePartyContext } from "../party/party-context";
import { VenueFinder } from "./VenueFinder";

/** Party tab: the venue finder bound to the party's shared (active) search. */
export function VenuesTab() {
	const { party, partyId, members, refresh } = usePartyContext();
	// The search this finder instance shows. Changes when this browser saves a new search, or when the
	// user chooses to load a newer search someone else started.
	const [shownSearchId, setShownSearchId] = useState(party.activeSearchId ?? "");
	const [finderKey, setFinderKey] = useState(0);
	// Default group size: confirmed headcount (yes + plus-ones), else the member count. The finder renders
	// straight away with the member count and adopts the headcount when it arrives (unless edited).
	const headcount = useHeadcount();
	const defaultGroupSize = headcount.confirmed !== undefined && headcount.confirmed >= 2 ? headcount.confirmed
		: members.length >= 2 ? members.length : undefined;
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
				defaultGroupSize={defaultGroupSize}
				onSearchSaved={(searchId) => {
					setShownSearchId(searchId);
					void refresh();
				}}
			/>
		</div>
	);
}
