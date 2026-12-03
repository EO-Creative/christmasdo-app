import { useId, type MouseEvent } from "react";
import {
	describeReferenceVenue, MAX_CATEGORIES_PER_TYPE, MAX_KEYWORDS, type ReferenceVenue, type SearchIntent, type VenueType,
} from "../../shared/search-intent.ts";
import {
	activityTaxonomy, categoryLabel, cuisineTaxonomy, drinkTaxonomy, vibeKeyword, vibeKeywords, type TaxonomyCategory,
} from "../../shared/venue-taxonomy.ts";
import { addCategory, addKeyword, removeCategory, removeKeyword, removeReference, removeSocialGames } from "./intent-edits";
import { venueTypeLabels } from "./venue-helpers";
import "./intent-panel.css";

export interface IntentPanelProps {
	intent: SearchIntent;
	/** The description, so removing an example venue keeps what the description asks for itself. */
	prompt?: string;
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

type RemoveHandler = (event: MouseEvent<HTMLButtonElement>) => void;

function RemoveButton({ label, focusKey, onRemove }: { label: string; focusKey: string; onRemove: RemoveHandler }) {
	return (
		<button type="button" className="vf-intent-chip-remove" data-focus-key={focusKey} onClick={onRemove} aria-label={label}>
			<span aria-hidden="true">×</span>
		</button>
	);
}

function Chip({ label, focusKey, onRemove, tone }: { label: string; focusKey: string; onRemove?: RemoveHandler; tone?: "keyword" }) {
	return (
		<li className={tone ? `vf-intent-chip vf-intent-chip-${tone}` : "vf-intent-chip"}>
			<span>{label}</span>
			{onRemove && <RemoveButton label={`Remove ${label}`} focusKey={focusKey} onRemove={onRemove} />}
		</li>
	);
}

const categoryGroups: Array<{ type: VenueType; label: string; entries: readonly TaxonomyCategory[] }> = [
	{ type: "activities", label: "Activities", entries: activityTaxonomy },
	{ type: "food", label: "Food", entries: cuisineTaxonomy },
	{ type: "drinks", label: "Drinks", entries: drinkTaxonomy },
];

/**
 * What the description was understood as: example venues ("Similar to Flight Club: darts, social games"),
 * categories by venue type and vibe keywords, each as a removable chip, plus one "Add" picker.
 */
export function IntentPanel({ intent, prompt = "", status, onChange }: IntentPanelProps) {
	const addId = useId();
	const references = intent.referenceVenues ?? [];
	const keywords = intent.keywords ?? [];
	const idsByType: Record<VenueType, string[]> = {
		activities: intent.activityCategories, food: intent.cuisineCategories, drinks: intent.drinkCategories ?? [],
	};
	const chosen = new Set([...intent.activityCategories, ...intent.cuisineCategories, ...(intent.drinkCategories ?? []), ...keywords]);
	const keywordsFull = keywords.length >= MAX_KEYWORDS;
	const edit = onChange;

	/** Applies a removal, then moves focus to the next chip's remove button (or the Add picker). */
	function handleRemove(event: MouseEvent<HTMLButtonElement>, apply: () => SearchIntent) {
		if (!edit) return;
		const root = event.currentTarget.closest<HTMLElement>(".vf-intent-root");
		const buttons = [...(root?.querySelectorAll<HTMLElement>("[data-focus-key]") ?? [])];
		const index = buttons.indexOf(event.currentTarget);
		const nextKey = (buttons[index + 1] ?? buttons[index - 1])?.dataset.focusKey;
		edit(apply());
		// After React has committed the change.
		window.setTimeout(() => {
			const next = nextKey ? root?.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(nextKey)}"]`) : null;
			(next ?? root?.querySelector<HTMLElement>(".vf-intent-add select"))?.focus();
		}, 0);
	}
	const remover = (apply: () => SearchIntent): RemoveHandler | undefined =>
		edit ? (event) => handleRemove(event, apply) : undefined;

	const handleAdd = (value: string) => {
		if (!edit || !value) return;
		const [kind, id] = value.split(":");
		edit(kind === "keyword" ? addKeyword(intent, id) : addCategory(intent, id));
	};

	return (
		<div className="vf-intent vf-intent-root">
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
					{references.map((venue) => {
						const onRemove = remover(() => removeReference(intent, venue.name, prompt));
						return (
							<li key={venue.name} className="vf-intent-reference">
								<p>
									Similar to <strong>{venue.name}</strong>: {referenceSummary(venue)}
									{referenceOrigin(venue) && <span className="vf-intent-origin"> ({referenceOrigin(venue)})</span>}
								</p>
								{onRemove && <RemoveButton label={`Remove example venue ${venue.name}`} focusKey={`reference:${venue.name}`} onRemove={onRemove} />}
							</li>
						);
					})}
				</ul>
			)}

			{(categoryGroups.some(({ type }) => idsByType[type].length) || intent.socialGames) && (
				<dl className="vf-intent-groups">
					{categoryGroups.map(({ type }) => (idsByType[type].length > 0 || (type === "activities" && intent.socialGames)) && (
						<div className="vf-intent-group" key={type}>
							<dt>{venueTypeLabels[type]}</dt>
							<dd>
								<ul className="vf-intent-chips">
									{type === "activities" && intent.socialGames && (
										<Chip label="social games" focusKey="social-games" onRemove={remover(() => removeSocialGames(intent, prompt))} />
									)}
									{idsByType[type].map((id) => (
										<Chip key={id} label={categoryLabel(id)} focusKey={`category:${id}`} onRemove={remover(() => removeCategory(intent, id))} />
									))}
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
							<Chip key={id} tone="keyword" label={vibeKeyword(id)?.label ?? id} focusKey={`keyword:${id}`}
								onRemove={remover(() => removeKeyword(intent, id))} />
						))}
					</ul>
				</div>
			)}

			{edit && (
				<div className="vf-intent-add">
					<label htmlFor={addId}>Add a category or preference</label>
					<select id={addId} value="" onChange={(event) => handleAdd(event.target.value)}
						aria-describedby={keywordsFull ? `${addId}-full` : undefined}>
						<option value="">Choose…</option>
						{categoryGroups.filter(({ type }) => idsByType[type].length < MAX_CATEGORIES_PER_TYPE).map(({ label, entries }) => (
							<optgroup key={label} label={label}>
								{entries.filter(({ id }) => !chosen.has(id)).map(({ id, label: name }) => <option key={id} value={`category:${id}`}>{name}</option>)}
							</optgroup>
						))}
						{!keywordsFull && (
							<optgroup label="Preferences (ranked higher)">
								{vibeKeywords.filter(({ id }) => !chosen.has(id)).map(({ id, label }) => <option key={id} value={`keyword:${id}`}>{label}</option>)}
							</optgroup>
						)}
					</select>
					{keywordsFull && <p className="field-hint" id={`${addId}-full`}>Up to {MAX_KEYWORDS} preferences; remove one to add another.</p>}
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
