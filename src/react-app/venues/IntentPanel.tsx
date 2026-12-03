import { useId } from "react";
import { describeReferenceVenue, type ReferenceVenue, type SearchIntent, type VenueType } from "../../shared/search-intent.ts";
import { activityTaxonomy, categoryLabel, cuisineTaxonomy, drinkTaxonomy, vibeKeyword, vibeKeywords } from "../../shared/venue-taxonomy.ts";
import { addCategory, addKeyword, removeCategory, removeKeyword, removeReference, removeSocialGames } from "./intent-edits";
import { venueTypeLabels } from "./venue-helpers";
import "./intent-panel.css";

export interface IntentPanelProps {
	intent: SearchIntent;
	/** One sentence on where the interpretation came from. */
	status: string;
	/** Omit for a read-only panel. */
	onChange?: (intent: SearchIntent) => void;
}

function referenceSummary(venue: ReferenceVenue): string {
	const description = describeReferenceVenue(venue);
	if (venue.source === "unknown" || !description) return "not recognised; add categories to search for something similar";
	return description;
}

function referenceOrigin(venue: ReferenceVenue): string {
	if (venue.source === "nearby") return venue.address ? `found nearby, ${venue.address}` : "found nearby";
	if (venue.source === "knowledge") return "not found nearby; from general knowledge";
	return "";
}

function Chip({ label, onRemove, tone }: { label: string; onRemove?: () => void; tone?: "keyword" | "reference" }) {
	return (
		<li className={tone ? `vf-intent-chip vf-intent-chip-${tone}` : "vf-intent-chip"}>
			<span>{label}</span>
			{onRemove && (
				<button type="button" className="vf-intent-chip-remove" onClick={onRemove} aria-label={`Remove ${label}`}>
					<span aria-hidden="true">×</span>
				</button>
			)}
		</li>
	);
}

/**
 * What the description was understood as: example venues ("Similar to Flight Club: darts, social games"),
 * categories by venue type and vibe keywords, each as a removable chip, plus one "Add" picker.
 */
export function IntentPanel({ intent, status, onChange }: IntentPanelProps) {
	const addId = useId();
	const references = intent.referenceVenues ?? [];
	const keywords = intent.keywords ?? [];
	const groups: Array<{ type: VenueType; ids: string[] }> = [
		{ type: "activities", ids: intent.activityCategories },
		{ type: "food", ids: intent.cuisineCategories },
		{ type: "drinks", ids: intent.drinkCategories ?? [] },
	];
	const chosen = new Set([...intent.activityCategories, ...intent.cuisineCategories, ...(intent.drinkCategories ?? []), ...keywords]);
	const edit = onChange;

	const handleAdd = (value: string) => {
		if (!edit || !value) return;
		const [kind, id] = value.split(":");
		edit(kind === "keyword" ? addKeyword(intent, id) : addCategory(intent, id));
	};

	return (
		<div className="vf-intent">
			<div className="vf-intent" role="status">
				<p>{status}</p>
				<p>
					<strong>Suggested categories:</strong>{" "}
					{intent.types.length ? intent.types.map((type) => venueTypeLabels[type]).join(", ") : "none recognised yet; choose categories below for a broad search"}
					. You can edit these choices.
				</p>
			</div>

			{references.length > 0 && (
				<ul className="vf-intent-references" aria-label="Example venues">
					{references.map((venue) => (
						<li key={venue.name} className="vf-intent-reference">
							<p>
								Similar to <strong>{venue.name}</strong>: {referenceSummary(venue)}
								{referenceOrigin(venue) && <span className="vf-intent-origin"> ({referenceOrigin(venue)})</span>}
							</p>
							{edit && (
								<button type="button" className="vf-intent-chip-remove" onClick={() => edit(removeReference(intent, venue.name))}
									aria-label={`Remove example venue ${venue.name}`}>
									<span aria-hidden="true">×</span>
								</button>
							)}
						</li>
					))}
				</ul>
			)}

			{(groups.some(({ ids }) => ids.length) || intent.socialGames) && (
				<dl className="vf-intent-groups">
					{groups.map(({ type, ids }) => (ids.length > 0 || (type === "activities" && intent.socialGames)) && (
						<div className="vf-intent-group" key={type}>
							<dt>{venueTypeLabels[type]}</dt>
							<dd>
								<ul className="vf-intent-chips">
									{type === "activities" && intent.socialGames && (
										<Chip label="social games" onRemove={edit && (() => edit(removeSocialGames(intent)))} />
									)}
									{ids.map((id) => <Chip key={id} label={categoryLabel(id)} onRemove={edit && (() => edit(removeCategory(intent, id)))} />)}
								</ul>
							</dd>
						</div>
					))}
				</dl>
			)}

			{keywords.length > 0 && (
				<div className="vf-intent-group">
					<p className="vf-intent-group-label" id={`${addId}-prefer`}>Ranked higher</p>
					<ul className="vf-intent-chips" aria-labelledby={`${addId}-prefer`}>
						{keywords.map((id) => (
							<Chip key={id} tone="keyword" label={vibeKeyword(id)?.label ?? id} onRemove={edit && (() => edit(removeKeyword(intent, id)))} />
						))}
					</ul>
				</div>
			)}

			{edit && (
				<div className="vf-intent-add">
					<label htmlFor={addId}>Add a category or preference</label>
					<select id={addId} value="" onChange={(event) => handleAdd(event.target.value)}>
						<option value="">Choose…</option>
						{[["Activities", activityTaxonomy], ["Food", cuisineTaxonomy], ["Drinks", drinkTaxonomy]].map(([label, entries]) => (
							<optgroup key={label as string} label={label as string}>
								{(entries as typeof activityTaxonomy).filter(({ id }) => !chosen.has(id))
									.map(({ id, label: name }) => <option key={id} value={`category:${id}`}>{name}</option>)}
							</optgroup>
						))}
						<optgroup label="Preferences (ranked higher)">
							{vibeKeywords.filter(({ id }) => !chosen.has(id)).map(({ id, label }) => <option key={id} value={`keyword:${id}`}>{label}</option>)}
						</optgroup>
					</select>
				</div>
			)}

			{intent.limitations.length > 0 && (
				<ul className="vf-intent-limitations">
					{intent.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
				</ul>
			)}
		</div>
	);
}
