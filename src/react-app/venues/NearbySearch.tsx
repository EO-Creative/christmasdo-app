/**
 * "Search near a venue" (anchor search): the small pieces of UI the venue finder uses to re-centre a
 * search on one venue or plan stop, show that centre, and return to the town search.
 * Pure helpers live in nearby-utils.ts.
 */
import { useId, useState } from "react";
import type { SearchAnchor } from "../../shared/venue-search.ts";
import { anchorContext, anchorFromVenue, type AnchorOption } from "./nearby-utils";
import type { Venue } from "./types";
import "./nearby.css";

/** The "Find nearby…" action on a venue card (list, map panel and shortlist). */
export function NearbyButton({ venue, disabled, onFind }: { venue: Venue; disabled?: boolean; onFind: (anchor: SearchAnchor) => void }) {
	const anchor = anchorFromVenue(venue);
	if (!anchor) return null;
	return (
		<button type="button" className="nearby-button" disabled={disabled} onClick={() => onFind(anchor)}
			aria-label={`Find venues near ${anchor.name}`}>
			<span aria-hidden="true">📍 </span>Find nearby…
		</button>
	);
}

/** Marks the card of the venue the search is centred on. */
export function AnchorPill() {
	return <span className="pill pill-festive nearby-anchor-pill">Search centre</span>;
}

/** "Back to <town> search"; without a town (the anchor was the only location) it clears the anchor. */
export function BackToTownButton({ townLabel, disabled, onBack }: { townLabel?: string; disabled?: boolean; onBack: () => void }) {
	return (
		<button type="button" className="btn btn-secondary btn-sm nearby-back" disabled={disabled} onClick={onBack}>
			<span aria-hidden="true">← </span>{townLabel ? `Back to ${townLabel} search` : "Search by town instead"}
		</button>
	);
}

/** Shows the anchor the form will search ("Within 1 km of The Crown") with the way back to the town search. */
export function AnchorBanner({ anchor, radiusKm, townLabel, disabled, onBack }: {
	anchor: SearchAnchor;
	radiusKm: number;
	townLabel?: string;
	disabled?: boolean;
	onBack: () => void;
}) {
	return (
		<div className="nearby-banner">
			<p className="nearby-banner-text">
				<span className="nearby-banner-icon" aria-hidden="true">★</span>
				<span>{anchorContext(anchor, radiusKm)}</span>
			</p>
			<BackToTownButton townLabel={townLabel} disabled={disabled} onBack={onBack} />
		</div>
	);
}

/** Lets the party search near a stop on its plan (itinerary items that have coordinates). */
export function PlanAnchorPicker({ options, disabled, onPick }: {
	options: AnchorOption[];
	disabled?: boolean;
	onPick: (option: AnchorOption) => void;
}) {
	const id = useId();
	const [selectedId, setSelectedId] = useState("");
	if (options.length === 0) return null;
	const selected = options.find((option) => option.id === selectedId) ?? options[0];
	return (
		<div className="nearby-plan">
			<label htmlFor={id}>Or search near a stop in your plan</label>
			<div className="nearby-plan-row">
				<select id={id} className="input" value={selected.id} onChange={(event) => setSelectedId(event.target.value)}>
					{options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
				</select>
				<button type="button" className="btn btn-secondary nearby-plan-button" disabled={disabled} onClick={() => onPick(selected)}>
					Search nearby
				</button>
			</div>
		</div>
	);
}
