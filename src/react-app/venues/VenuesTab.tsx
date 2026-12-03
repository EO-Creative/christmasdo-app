import { useMemo, useState } from "react";
import { useHeadcount } from "../guests/guests-api";
import { useItinerary } from "../itinerary/itinerary-data";
import { usePartyContext } from "../party/party-context";
import { itineraryAnchorOptions } from "./nearby-utils";
import { VenueFinder } from "./VenueFinder";

/** Party tab: the venue finder bound to the party's shared (active) search. */
export function VenuesTab() {
	const { party, partyId, members, refresh, api } = usePartyContext();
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
	// Stops on the party's plan that have coordinates can be searched near ("food within 1 km of …").
	const itinerary = useItinerary(api, partyId);
	const anchorOptions = useMemo(() => itinerary.state.status === "ready" ? itineraryAnchorOptions(itinerary.state.data) : [],
		[itinerary.state]);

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
				anchorOptions={anchorOptions}
				onSearchSaved={(searchId) => {
					setShownSearchId(searchId);
					void refresh();
				}}
			/>
		</div>
	);
}
