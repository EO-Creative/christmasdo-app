import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { requestJson } from "../lib/api";
import type { GeocodingResult, LocationSearchResponse } from "../lib/location";

export interface LocationComboboxProps {
	/** Input id; also used to derive ids for the listbox, options and status. */
	id: string;
	label: ReactNode;
	hint?: ReactNode;
	/** The text in the input. */
	value: string;
	/** The chosen suggestion, if the text came from one. */
	selected?: GeocodingResult;
	/** Called as the user types; the parent should clear `selected`. */
	onValueChange: (text: string) => void;
	onSelect: (place: GeocodingResult) => void;
	placeholder?: string;
	required?: boolean;
	/** Wrapper class, e.g. "field" (shared) or "form-group location-field" (venue finder). */
	className?: string;
}

/**
 * Accessible town/city autocomplete backed by /api/suggest (debounced, ≥3 characters).
 * Free text is allowed: the parent can geocode the typed text if nothing is selected.
 */
export function LocationCombobox({
	id, label, hint, value, selected, onValueChange, onSelect, placeholder, required, className = "field",
}: LocationComboboxProps) {
	const [suggestions, setSuggestions] = useState<GeocodingResult[]>([]);
	const [open, setOpen] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const [activeIndex, setActiveIndex] = useState(-1);
	const listId = `${id}-suggestions`;
	const statusId = `${id}-status`;
	const hintId = `${id}-hint`;

	useEffect(() => {
		const query = value.trim();
		const controller = new AbortController();
		setSuggestions([]);
		setActiveIndex(-1);
		setError("");

		if (selected || query.length < 3) {
			setLoading(false);
			return () => controller.abort();
		}

		const timer = window.setTimeout(async () => {
			setLoading(true);
			try {
				const data = await requestJson<LocationSearchResponse>(`/api/suggest?q=${encodeURIComponent(query)}`, { signal: controller.signal });
				if (!controller.signal.aborted) {
					setSuggestions(Array.isArray(data.results) ? data.results : []);
					setOpen(true);
				}
			} catch {
				if (!controller.signal.aborted) {
					setError("Suggestions are unavailable right now. You can still search using this location.");
					setOpen(true);
				}
			} finally {
				if (!controller.signal.aborted) setLoading(false);
			}
		}, 350);

		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [value, selected]);

	const choose = (place: GeocodingResult) => {
		onSelect(place);
		setSuggestions([]);
		setOpen(false);
		setActiveIndex(-1);
		setError("");
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === "ArrowDown" && suggestions.length > 0) {
			event.preventDefault();
			setOpen(true);
			setActiveIndex((current) => (current + 1) % suggestions.length);
		} else if (event.key === "ArrowUp" && suggestions.length > 0) {
			event.preventDefault();
			setOpen(true);
			setActiveIndex((current) => (current <= 0 ? suggestions.length - 1 : current - 1));
		} else if (event.key === "Enter" && open && activeIndex >= 0) {
			event.preventDefault();
			choose(suggestions[activeIndex]);
		} else if (event.key === "Escape" || event.key === "Enter") {
			setOpen(false);
			setActiveIndex(-1);
		}
	};

	const expanded = open && suggestions.length > 0;
	return (
		<div className={className}>
			<label htmlFor={id}>{label}</label>
			{hint && <p className="field-hint" id={hintId}>{hint}</p>}
			<div className="combobox">
				<input
					id={id}
					type="text"
					value={value}
					onChange={(event) => {
						onValueChange(event.target.value);
						setOpen(true);
					}}
					onKeyDown={handleKeyDown}
					onFocus={() => {
						if (value.trim().length >= 3 && suggestions.length > 0) setOpen(true);
					}}
					onBlur={() => setOpen(false)}
					role="combobox"
					aria-autocomplete="list"
					aria-expanded={expanded}
					aria-controls={listId}
					aria-activedescendant={open && activeIndex >= 0 ? `${id}-suggestion-${activeIndex}` : undefined}
					aria-describedby={hint ? `${hintId} ${statusId}` : statusId}
					placeholder={placeholder}
					autoComplete="off"
					maxLength={200}
					required={required}
				/>
				{expanded && (
					<ul className="suggestions-list" id={listId} role="listbox">
						{suggestions.map((suggestion, index) => (
							<li
								className={index === activeIndex ? "suggestion-option active" : "suggestion-option"}
								id={`${id}-suggestion-${index}`}
								key={suggestion.id}
								role="option"
								aria-selected={index === activeIndex}
								onMouseDown={(event) => event.preventDefault()}
								onMouseEnter={() => setActiveIndex(index)}
								onClick={() => choose(suggestion)}
							>
								{suggestion.label}
							</li>
						))}
					</ul>
				)}
			</div>
			<p className="suggestion-message" id={statusId} role="status" aria-live="polite">
				{loading && "Searching locations…"}
				{!loading && error}
				{!loading && !error && open && !selected && value.trim().length >= 3 && suggestions.length === 0 && "No suggestions found; you can still use this location."}
			</p>
		</div>
	);
}
