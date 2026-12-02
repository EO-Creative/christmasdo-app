import { useId, useState, type FormEvent } from "react";
import {
	ITINERARY_KINDS, ITINERARY_LIMITS, durationMinutes, formatDuration, isTime, kindEmoji, kindLabels,
	type ItineraryItemInput, type ItineraryKind, type VoteCategory,
} from "../../shared/itinerary.ts";
import { errorMessage } from "../lib/api";
import type { ShortlistOption } from "./itinerary-data";

const NO_VENUE = "";
const CUSTOM = "__custom";
const CURRENT = "__current";

const kindForCategory: Record<VoteCategory, ItineraryKind> = { activities: "activity", food: "food", drinks: "drinks" };

const optionKey = (option: Pick<ShortlistOption, "category" | "venueId">) => `${option.category}:${option.venueId}`;

interface ItemFormProps {
	initial?: ItineraryItemInput;
	defaultStart: string;
	options: readonly ShortlistOption[];
	/** True while the shortlist is still loading (keeps an existing venue instead of dropping it). */
	optionsLoading?: boolean;
	submitLabel: string;
	onSubmit: (input: ItineraryItemInput) => Promise<void>;
	onCancel: () => void;
}

/** Add / edit form for one itinerary item. */
export function ItemForm({ initial, defaultStart, options, optionsLoading = false, submitLabel, onSubmit, onCancel }: ItemFormProps) {
	const id = useId();
	const [kind, setKind] = useState<ItineraryKind>(initial?.kind ?? "activity");
	const [startTime, setStartTime] = useState(initial?.startTime ?? defaultStart);
	const [endTime, setEndTime] = useState(initial?.endTime ?? "");
	const [title, setTitle] = useState(initial?.title ?? "");
	const [notes, setNotes] = useState(initial?.notes ?? "");
	// The item's own venue as a shortlist option, once the shortlist has loaded.
	const initialOption = initial?.venueId ? options.find((option) => option.venueId === initial.venueId && option.category === categoryOf(initial.kind))
		?? options.find((option) => option.venueId === initial.venueId) : undefined;
	const [choice, setVenueChoice] = useState(() => {
		if (!initial || (!initial.venueName && !initial.venueId && initial.lat === null)) return NO_VENUE;
		// Keep the stored venue (id + coordinates) as-is; it resolves to the shortlist entry when that loads.
		if (initial.venueId || initial.lat !== null) return CURRENT;
		return CUSTOM;
	});
	const venueChoice = choice === CURRENT && initialOption ? optionKey(initialOption) : choice;
	const [venueName, setVenueName] = useState(initial?.venueName ?? "");
	const [venueAddress, setVenueAddress] = useState(initial?.venueAddress ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const chooseVenue = (value: string) => {
		setVenueChoice(value);
		const option = options.find((candidate) => optionKey(candidate) === value);
		if (option) {
			if (!title.trim()) setTitle(option.name.slice(0, ITINERARY_LIMITS.title));
			if (!initial) setKind(kindForCategory[option.category]);
		}
		if (value === CUSTOM && venueChoice !== CUSTOM) {
			setVenueName("");
			setVenueAddress("");
		}
	};

	const venueFields = (): Pick<ItineraryItemInput, "venueName" | "venueAddress" | "lat" | "lon" | "venueId"> => {
		const option = options.find((candidate) => optionKey(candidate) === venueChoice);
		if (option) return { venueName: option.name, venueAddress: option.address, lat: option.lat, lon: option.lon, venueId: option.venueId };
		if (venueChoice === CURRENT && initial) {
			return { venueName: initial.venueName, venueAddress: initial.venueAddress, lat: initial.lat, lon: initial.lon, venueId: initial.venueId };
		}
		if (venueChoice === CUSTOM) return { venueName: venueName.trim() || null, venueAddress: venueAddress.trim() || null, lat: null, lon: null, venueId: null };
		return { venueName: null, venueAddress: null, lat: null, lon: null, venueId: null };
	};

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (!isTime(startTime)) return setError("Choose a start time.");
		if (endTime && endTime === startTime) return setError("The end time must be different from the start time.");
		if (!title.trim()) return setError("Give this item a title.");
		setBusy(true);
		setError("");
		try {
			await onSubmit({ kind, startTime, endTime: endTime || null, title: title.trim(), notes: notes.trim() || null, ...venueFields() });
		} catch (caught) {
			setError(errorMessage(caught, "Could not save this item."));
			setBusy(false);
		}
	};

	const crossesMidnight = isTime(startTime) && isTime(endTime) && endTime < startTime;

	return (
		<form className="itinerary-form" onSubmit={submit} noValidate>
			<div className="itinerary-form-grid">
				<div className="field">
					<label htmlFor={`${id}-kind`}>What’s happening</label>
					<select id={`${id}-kind`} value={kind} onChange={(event) => setKind(event.target.value as ItineraryKind)}>
						{ITINERARY_KINDS.map((value) => <option key={value} value={value}>{kindEmoji[value]} {kindLabels[value]}</option>)}
					</select>
				</div>
				<div className="field">
					<label htmlFor={`${id}-start`}>Starts</label>
					<input id={`${id}-start`} type="time" required value={startTime} onChange={(event) => setStartTime(event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-end`}>Ends <span className="optional">(optional)</span></label>
					<input id={`${id}-end`} type="time" value={endTime} onChange={(event) => setEndTime(event.target.value)} aria-describedby={`${id}-end-hint`} />
					<p className="field-hint" id={`${id}-end-hint`}>
						{crossesMidnight ? `Finishes after midnight (${formatDuration(durationMinutes(startTime, endTime))}).` : "Leave blank if it’s open-ended."}
					</p>
				</div>
			</div>
			<div className="field">
				<label htmlFor={`${id}-title`}>Title</label>
				<input id={`${id}-title`} value={title} maxLength={ITINERARY_LIMITS.title} required placeholder="Dinner at the Bistro"
					onChange={(event) => setTitle(event.target.value)} />
			</div>
			<div className="field">
				<label htmlFor={`${id}-venue`}>Venue</label>
				<select id={`${id}-venue`} value={venueChoice} onChange={(event) => chooseVenue(event.target.value)} aria-describedby={`${id}-venue-hint`}>
					<option value={NO_VENUE}>No venue</option>
					{venueChoice === CURRENT && initial && <option value={CURRENT}>{initial.venueName ?? "Current venue"} (current)</option>}
					{options.length > 0 && (
						<optgroup label="From the shortlist">
							{options.map((option) => <option key={optionKey(option)} value={optionKey(option)}>{option.label}</option>)}
						</optgroup>
					)}
					<option value={CUSTOM}>Somewhere else…</option>
				</select>
				<p className="field-hint" id={`${id}-venue-hint`}>
					{optionsLoading ? "Loading the shortlist…" : options.length ? "Shortlisted venues include their map location, so walking times can be shown." : "Shortlist venues in the Venues tab to pick them here."}
				</p>
			</div>
			{venueChoice === CUSTOM && (
				<div className="itinerary-form-grid">
					<div className="field">
						<label htmlFor={`${id}-venue-name`}>Place name</label>
						<input id={`${id}-venue-name`} value={venueName} maxLength={ITINERARY_LIMITS.venueName} onChange={(event) => setVenueName(event.target.value)} />
					</div>
					<div className="field">
						<label htmlFor={`${id}-venue-address`}>Address <span className="optional">(optional)</span></label>
						<input id={`${id}-venue-address`} value={venueAddress} maxLength={ITINERARY_LIMITS.venueAddress} onChange={(event) => setVenueAddress(event.target.value)} />
					</div>
				</div>
			)}
			<div className="field">
				<label htmlFor={`${id}-notes`}>Notes <span className="optional">(optional)</span></label>
				<textarea id={`${id}-notes`} rows={2} value={notes} maxLength={ITINERARY_LIMITS.notes} placeholder="Booking under ‘Acme’, deposit paid"
					aria-describedby={`${id}-notes-hint`} onChange={(event) => setNotes(event.target.value)} />
				<p className="field-hint" id={`${id}-notes-hint`}>Visible to anyone with the party link or calendar feed, so leave out anything private.</p>
			</div>
			<p className="field-error" role="alert">{error}</p>
			<div className="cluster">
				<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : submitLabel}</button>
				<button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>
			</div>
		</form>
	);
}

function categoryOf(kind: ItineraryKind): VoteCategory | undefined {
	return kind === "activity" ? "activities" : kind === "food" ? "food" : kind === "drinks" ? "drinks" : undefined;
}
