import { useId, useState, type FormEvent } from "react";
import {
	DIETARY_TAGS, MAX_GUEST_NOTE_LENGTH, MAX_PLUS_ONES, RSVP_STATUSES, dietaryLabels, rsvpLabels, type DietaryTag, type RsvpStatus,
} from "../../shared/guests.ts";
import { errorMessage } from "../lib/api";
import type { Guest, GuestUpdate } from "./guests-api";

interface GuestFormProps {
	/** Starting values; omit for a brand-new guest. */
	initial?: Pick<Guest, "name" | "rsvp" | "plusOnes" | "dietary" | "dietaryNotes" | "accessibilityNotes" | "organiserNoted">;
	/** Organiser forms edit the name and RSVP too; the member's own form leaves RSVP to the big buttons. */
	includeName?: boolean;
	includeRsvp?: boolean;
	submitLabel: string;
	busyLabel: string;
	onSubmit: (update: GuestUpdate) => Promise<void>;
	onCancel?: () => void;
	/** Clear the form after a successful submit (used by "add a guest"). */
	resetOnSuccess?: boolean;
}

/** Plus-ones stepper, dietary chips and private notes (optionally name and RSVP), with inline errors. */
export function GuestForm({ initial, includeName = false, includeRsvp = false, submitLabel, busyLabel, onSubmit, onCancel, resetOnSuccess = false }: GuestFormProps) {
	const id = useId();
	const [name, setName] = useState(initial?.name ?? "");
	const [rsvp, setRsvp] = useState<RsvpStatus>(initial?.rsvp ?? "pending");
	const [plusOnes, setPlusOnes] = useState(initial?.plusOnes ?? 0);
	const [dietary, setDietary] = useState<DietaryTag[]>(initial?.dietary ?? []);
	const [dietaryNotes, setDietaryNotes] = useState(initial?.dietaryNotes ?? "");
	const [accessibilityNotes, setAccessibilityNotes] = useState(initial?.accessibilityNotes ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const lockedNotes = initial?.organiserNoted ?? [];

	const toggleTag = (tag: DietaryTag) => {
		setDietary((current) => current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]);
	};

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setError("");
		setBusy(true);
		try {
			// A note field the organiser filled in (hidden from the guest) is only sent if the guest
			// writes something, so saving the form never wipes the organiser's note.
			const dietaryText = dietaryNotes.trim() || null;
			const accessibilityText = accessibilityNotes.trim() || null;
			await onSubmit({
				...(includeName ? { name: name.trim() } : {}),
				...(includeRsvp ? { rsvp } : {}),
				plusOnes,
				dietary,
				...(dietaryText || !lockedNotes.includes("dietary") ? { dietaryNotes: dietaryText } : {}),
				...(accessibilityText || !lockedNotes.includes("accessibility") ? { accessibilityNotes: accessibilityText } : {}),
			});
			if (resetOnSuccess) {
				setName("");
				setRsvp("pending");
				setPlusOnes(0);
				setDietary([]);
				setDietaryNotes("");
				setAccessibilityNotes("");
			}
		} catch (caught) {
			setError(errorMessage(caught, "Could not save. Please try again."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<form className="guests-form" onSubmit={submit}>
			{includeName && (
				<div className="field">
					<label htmlFor={`${id}-name`}>Name</label>
					<input id={`${id}-name`} className="input" value={name} onChange={(event) => setName(event.target.value)}
						maxLength={60} required autoComplete="off" placeholder="e.g. Nan from Finance" />
				</div>
			)}
			{includeRsvp && (
				<div className="field">
					<label htmlFor={`${id}-rsvp`}>RSVP</label>
					<select id={`${id}-rsvp`} value={rsvp} onChange={(event) => setRsvp(event.target.value as RsvpStatus)}>
						{RSVP_STATUSES.map((status) => <option key={status} value={status}>{rsvpLabels[status]}</option>)}
					</select>
				</div>
			)}

			<div className="field">
				<span className="field-label" id={`${id}-plus-label`}>Bringing anyone?</span>
				<div className="guests-stepper" role="group" aria-labelledby={`${id}-plus-label`}>
					<button type="button" className="btn btn-secondary guests-stepper-btn" onClick={() => setPlusOnes((value) => Math.max(0, value - 1))}
						disabled={plusOnes <= 0} aria-label="One fewer plus-one">−</button>
					<output className="guests-stepper-value" aria-live="polite">
						{plusOnes === 0 ? "Just me" : `+${plusOnes} ${plusOnes === 1 ? "guest" : "guests"}`}
					</output>
					<button type="button" className="btn btn-secondary guests-stepper-btn" onClick={() => setPlusOnes((value) => Math.min(MAX_PLUS_ONES, value + 1))}
						disabled={plusOnes >= MAX_PLUS_ONES} aria-label="One more plus-one">+</button>
				</div>
			</div>

			<fieldset className="field guests-chips-field">
				<legend className="field-label">Dietary needs <span className="optional">(optional)</span></legend>
				<div className="guests-chips">
					{DIETARY_TAGS.map((tag) => (
						<label key={tag} className={dietary.includes(tag) ? "guests-chip guests-chip-on" : "guests-chip"}>
							<input type="checkbox" className="visually-hidden" checked={dietary.includes(tag)} onChange={() => toggleTag(tag)} />
							{dietaryLabels[tag]}
						</label>
					))}
				</div>
			</fieldset>

			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-diet`}>Allergies or other food notes <span className="optional">(optional)</span></label>
					<input id={`${id}-diet`} className="input" value={dietaryNotes} onChange={(event) => setDietaryNotes(event.target.value)}
						maxLength={MAX_GUEST_NOTE_LENGTH} placeholder="e.g. Severe peanut allergy" aria-describedby={`${id}-private`} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-access`}>Accessibility needs <span className="optional">(optional)</span></label>
					<input id={`${id}-access`} className="input" value={accessibilityNotes} onChange={(event) => setAccessibilityNotes(event.target.value)}
						maxLength={MAX_GUEST_NOTE_LENGTH} placeholder="e.g. Step-free access" aria-describedby={`${id}-private`} />
				</div>
			</div>
			<p className="field-hint guests-private-hint" id={`${id}-private`}>
				<span aria-hidden="true">🔒</span> Notes are only shared with the organiser.
				{lockedNotes.length > 0 && " The organiser has noted some details for you already; anything you write here replaces their note."}
			</p>

			<div className="cluster">
				<button type="submit" className="btn btn-primary" disabled={busy || (includeName && !name.trim())}>{busy ? busyLabel : submitLabel}</button>
				{onCancel && <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>}
			</div>
			<p className="field-error" role="alert">{error}</p>
		</form>
	);
}
