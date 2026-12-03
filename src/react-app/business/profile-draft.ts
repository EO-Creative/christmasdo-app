/** Venue profile form state <-> API fields (used by VenueProfileForm, the editor and the new-venue page). */
import type { VenueType } from "../../shared/search-intent.ts";
import type { VenueProfileFields } from "../../shared/venue-profile.ts";
import { parseMoneyToPence, penceToInput } from "../lib/format";

/** The editable profile as form text. */
export interface ProfileDraft {
	name: string;
	address: string;
	website: string;
	phone: string;
	venueType: VenueType;
	category: string;
	description: string;
	capacitySeated: string;
	capacityStanding: string;
	priceMin: string;
	priceMax: string;
	privateHire: boolean;
}

export const emptyDraft: ProfileDraft = {
	name: "", address: "", website: "", phone: "", venueType: "drinks", category: "catering.pub", description: "",
	capacitySeated: "", capacityStanding: "", priceMin: "", priceMax: "", privateHire: false,
};

export function draftFromVenue(venue: VenueProfileFields): ProfileDraft {
	return {
		name: venue.name,
		address: venue.address ?? "",
		website: venue.website ?? "",
		phone: venue.phone ?? "",
		venueType: venue.venueType,
		category: venue.category,
		description: venue.description ?? "",
		capacitySeated: venue.capacitySeated === null ? "" : String(venue.capacitySeated),
		capacityStanding: venue.capacityStanding === null ? "" : String(venue.capacityStanding),
		priceMin: penceToInput(venue.pricePerHeadMinPence),
		priceMax: penceToInput(venue.pricePerHeadMaxPence),
		privateHire: venue.privateHire,
	};
}

function parseCapacity(text: string, label: string): number | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	if (!/^\d{1,5}$/.test(trimmed) || Number(trimmed) < 1 || Number(trimmed) > 10000) {
		throw new Error(`${label} must be a whole number between 1 and 10,000.`);
	}
	return Number(trimmed);
}

function parsePrice(text: string, label: string): number | null {
	const pence = parseMoneyToPence(text);
	if (pence === undefined) throw new Error(`${label} must be an amount like 25 or 25.50.`);
	return pence;
}

/** Converts the form to API fields, or throws an Error with a friendly message. */
export function fieldsFromDraft(draft: ProfileDraft): VenueProfileFields {
	return {
		name: draft.name.trim(),
		address: draft.address.trim() || null,
		website: draft.website.trim() || null,
		phone: draft.phone.trim() || null,
		venueType: draft.venueType,
		category: draft.category,
		description: draft.description.trim() || null,
		capacitySeated: parseCapacity(draft.capacitySeated, "Seated capacity"),
		capacityStanding: parseCapacity(draft.capacityStanding, "Standing capacity"),
		pricePerHeadMinPence: parsePrice(draft.priceMin, "Minimum price per head"),
		pricePerHeadMaxPence: parsePrice(draft.priceMax, "Maximum price per head"),
		privateHire: draft.privateHire,
	};
}
