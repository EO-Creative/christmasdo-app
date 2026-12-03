import { useId } from "react";
import type { VenueType } from "../../shared/search-intent.ts";
import {
	VENUE_ADDRESS_MAX, VENUE_DESCRIPTION_MAX, VENUE_NAME_MAX, VENUE_PHONE_MAX, VENUE_WEBSITE_MAX, venueCategoryOptions,
} from "../../shared/venue-profile.ts";
import type { ProfileDraft } from "./profile-draft";

interface VenueProfileFormProps {
	draft: ProfileDraft;
	onChange: (draft: ProfileDraft) => void;
	/** Hide the address field (the new-venue page asks for it with the location). */
	hideAddress?: boolean;
}

/** The profile fields, shared by the new-venue page and the editor. */
export function VenueProfileForm({ draft, onChange, hideAddress = false }: VenueProfileFormProps) {
	const id = useId();
	const set = <K extends keyof ProfileDraft>(key: K, value: ProfileDraft[K]) => onChange({ ...draft, [key]: value });
	const remaining = VENUE_DESCRIPTION_MAX - draft.description.length;
	return (
		<div className="stack">
			<div className="field">
				<label htmlFor={`${id}-name`}>Venue name</label>
				<input id={`${id}-name`} className="input" value={draft.name} maxLength={VENUE_NAME_MAX} required onChange={(event) => set("name", event.target.value)} />
			</div>
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-type`}>Venue type</label>
					<select
						id={`${id}-type`}
						className="input"
						value={draft.venueType}
						onChange={(event) => {
							const venueType = event.target.value as VenueType;
							onChange({ ...draft, venueType, category: venueCategoryOptions[venueType][0].key });
						}}
					>
						<option value="drinks">Drinks</option>
						<option value="food">Food</option>
						<option value="activities">Activities</option>
					</select>
				</div>
				<div className="field">
					<label htmlFor={`${id}-category`}>Category</label>
					<select id={`${id}-category`} className="input" value={draft.category} onChange={(event) => set("category", event.target.value)}>
						{venueCategoryOptions[draft.venueType].map((option) => <option key={option.key} value={option.key}>{option.label}</option>)}
					</select>
				</div>
			</div>
			<div className="field">
				<label htmlFor={`${id}-description`}>Description <span className="optional">(optional)</span></label>
				<p className="field-hint" id={`${id}-description-hint`}>What makes it good for an office Christmas party: rooms, menus, packages.</p>
				<textarea
					id={`${id}-description`}
					className="input business-textarea"
					rows={5}
					maxLength={VENUE_DESCRIPTION_MAX}
					value={draft.description}
					aria-describedby={`${id}-description-hint ${id}-description-count`}
					onChange={(event) => set("description", event.target.value)}
				/>
				<p className="field-hint" id={`${id}-description-count`} aria-live="polite">{remaining} characters left</p>
			</div>
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-seated`}>Seated capacity <span className="optional">(optional)</span></label>
					<input id={`${id}-seated`} className="input" inputMode="numeric" value={draft.capacitySeated} onChange={(event) => set("capacitySeated", event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-standing`}>Standing capacity <span className="optional">(optional)</span></label>
					<input id={`${id}-standing`} className="input" inputMode="numeric" value={draft.capacityStanding} onChange={(event) => set("capacityStanding", event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-price-min`}>Price per head from <span className="optional">(optional)</span></label>
					<div className="input-affix">
						<span aria-hidden="true">£</span>
						<input id={`${id}-price-min`} className="input" inputMode="decimal" value={draft.priceMin} onChange={(event) => set("priceMin", event.target.value)} />
					</div>
				</div>
				<div className="field">
					<label htmlFor={`${id}-price-max`}>Price per head up to <span className="optional">(optional)</span></label>
					<div className="input-affix">
						<span aria-hidden="true">£</span>
						<input id={`${id}-price-max`} className="input" inputMode="decimal" value={draft.priceMax} onChange={(event) => set("priceMax", event.target.value)} />
					</div>
				</div>
			</div>
			<label className="business-checkbox">
				<input type="checkbox" checked={draft.privateHire} onChange={(event) => set("privateHire", event.target.checked)} />
				<span>Private hire available</span>
			</label>
			{!hideAddress && (
				<div className="field">
					<label htmlFor={`${id}-address`}>Address <span className="optional">(optional)</span></label>
					<input id={`${id}-address`} className="input" value={draft.address} maxLength={VENUE_ADDRESS_MAX} onChange={(event) => set("address", event.target.value)} />
				</div>
			)}
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${id}-website`}>Website <span className="optional">(optional)</span></label>
					<input id={`${id}-website`} className="input" type="text" inputMode="url" placeholder="https://" value={draft.website} maxLength={VENUE_WEBSITE_MAX} onChange={(event) => set("website", event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-phone`}>Phone <span className="optional">(optional)</span></label>
					<input id={`${id}-phone`} className="input" type="tel" value={draft.phone} maxLength={VENUE_PHONE_MAX} onChange={(event) => set("phone", event.target.value)} />
				</div>
			</div>
		</div>
	);
}
