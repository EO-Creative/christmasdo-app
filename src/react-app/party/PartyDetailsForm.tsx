import { useId, useState, type FormEvent } from "react";
import { LocationCombobox } from "../components/LocationCombobox";
import { errorMessage } from "../lib/api";
import { currencySymbol, parseMoneyToPence, penceToInput } from "../lib/format";
import type { GeocodingResult } from "../lib/location";
import { usePartyContext } from "./party-context";
import type { PartyDetailsInput } from "./types";

/** Organiser-only editor for the party's core details (PATCH /api/parties/:id). */
export function PartyDetailsForm({ onDone }: { onDone: () => void }) {
	const { party, partyId, api, refresh } = usePartyContext();
	const id = useId();
	const [name, setName] = useState(party.name);
	const [eventDate, setEventDate] = useState(party.eventDate ?? "");
	const [startTime, setStartTime] = useState(party.startTime ?? "");
	const [area, setArea] = useState(party.areaLabel ?? "");
	const [selectedArea, setSelectedArea] = useState<GeocodingResult | undefined>(() =>
		party.areaLabel && party.areaLat !== null && party.areaLon !== null
			? { id: party.areaLabel, label: party.areaLabel, lat: party.areaLat, lon: party.areaLon }
			: undefined);
	const [budget, setBudget] = useState(penceToInput(party.budgetPerHeadPence));
	const [notes, setNotes] = useState(party.notes ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		const budgetPerHeadPence = parseMoneyToPence(budget);
		if (budgetPerHeadPence === undefined) {
			setError("Enter the budget per head as an amount, e.g. 45 or 45.50.");
			return;
		}
		const areaLabel = area.trim() || null;
		const details: PartyDetailsInput = {
			name: name.trim(),
			eventDate: eventDate || null,
			startTime: startTime || null,
			areaLabel,
			areaLat: areaLabel && selectedArea ? selectedArea.lat : null,
			areaLon: areaLabel && selectedArea ? selectedArea.lon : null,
			budgetPerHeadPence,
			notes: notes.trim() || null,
		};
		setBusy(true);
		try {
			await api(`/api/parties/${partyId}`, { method: "PATCH", json: details });
			await refresh();
			onDone();
		} catch (caught) {
			setError(errorMessage(caught, "Could not save the party details."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<form className="details-form" onSubmit={save} aria-label="Edit party details">
			<div className="field">
				<label htmlFor={`${id}-name`}>Party name</label>
				<input id={`${id}-name`} className="input" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
			</div>
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-date`}>Date</label>
					<input id={`${id}-date`} className="input" type="date" value={eventDate} min="2000-01-01" max="2100-12-31" onChange={(event) => setEventDate(event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-time`}>Start time</label>
					<input id={`${id}-time`} className="input" type="time" value={startTime} onChange={(event) => setStartTime(event.target.value)} />
				</div>
			</div>
			<LocationCombobox
				id={`${id}-area`}
				label="Area"
				hint="The town or neighbourhood you’d like to celebrate in."
				value={area}
				selected={selectedArea}
				onValueChange={(text) => { setArea(text); setSelectedArea(undefined); }}
				onSelect={(place) => { setArea(place.label); setSelectedArea(place); }}
				placeholder="e.g. Manchester, UK"
			/>
			<div className="field">
				<label htmlFor={`${id}-budget`}>Budget per head</label>
				<div className="input-affix">
					<span aria-hidden="true">{currencySymbol(party.currency)}</span>
					<input id={`${id}-budget`} className="input" inputMode="decimal" value={budget} onChange={(event) => setBudget(event.target.value)} placeholder="45" maxLength={12} />
				</div>
			</div>
			<div className="field">
				<label htmlFor={`${id}-notes`}>Notes for everyone</label>
				<textarea id={`${id}-notes`} className="input" value={notes} onChange={(event) => setNotes(event.target.value)} maxLength={1000} rows={4}
					placeholder="Dress code, plus-ones, what’s included…" />
				<p className="field-hint">{notes.length}/1000</p>
			</div>
			<p className="field-error" role="alert">{error}</p>
			<div className="cluster">
				<button type="submit" className="btn btn-primary" disabled={busy}>{busy ? "Saving…" : "Save details"}</button>
				<button type="button" className="btn btn-ghost" onClick={onDone} disabled={busy}>Cancel</button>
			</div>
		</form>
	);
}
