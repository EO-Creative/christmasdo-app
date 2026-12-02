/**
 * Guests & RSVP: constants and pure logic shared by the Worker (routes/guests.ts) and the client
 * (react-app/guests). No I/O here; unit-tested in guests.test.mjs.
 */

export const RSVP_STATUSES = ["pending", "yes", "maybe", "no"] as const;
export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export const DIETARY_TAGS = [
	"vegetarian", "vegan", "pescatarian", "gluten_free", "dairy_free", "nut_allergy", "halal", "kosher", "no_alcohol",
] as const;
export type DietaryTag = (typeof DIETARY_TAGS)[number];

export const dietaryLabels: Record<DietaryTag, string> = {
	vegetarian: "Vegetarian",
	vegan: "Vegan",
	pescatarian: "Pescatarian",
	gluten_free: "Gluten-free",
	dairy_free: "Dairy-free",
	nut_allergy: "Nut allergy",
	halal: "Halal",
	kosher: "Kosher",
	no_alcohol: "No alcohol",
};

export const rsvpLabels: Record<RsvpStatus, string> = {
	pending: "Not replied",
	yes: "Coming",
	maybe: "Maybe",
	no: "Can’t make it",
};

export const MAX_PLUS_ONES = 3;
export const MAX_GUEST_NOTE_LENGTH = 200;

export function isRsvpStatus(value: unknown): value is RsvpStatus {
	return typeof value === "string" && (RSVP_STATUSES as readonly string[]).includes(value);
}

export function isDietaryTag(value: unknown): value is DietaryTag {
	return typeof value === "string" && (DIETARY_TAGS as readonly string[]).includes(value);
}

/** De-duplicates and orders tags as in {@link DIETARY_TAGS}. Assumes every entry is valid. */
export function normaliseDietary(tags: readonly DietaryTag[]): DietaryTag[] {
	return DIETARY_TAGS.filter((tag) => tags.includes(tag));
}

/** Database form: canonical comma-separated tags, or null for none. */
export function serialiseDietary(tags: readonly DietaryTag[]): string | null {
	const normalised = normaliseDietary(tags);
	return normalised.length ? normalised.join(",") : null;
}

/** Parses the stored column, silently dropping anything unrecognised. */
export function parseDietary(value: string | null | undefined): DietaryTag[] {
	if (!value) return [];
	return normaliseDietary(value.split(",").filter(isDietaryTag));
}

export interface GuestSummaryInput {
	rsvp: RsvpStatus;
	plusOnes: number;
	dietary: readonly DietaryTag[];
}

export interface GuestSummary {
	/** Members per RSVP status (plus-ones are not counted here). */
	counts: Record<RsvpStatus, number>;
	/** Plus-ones of guests who said yes. */
	plusOnes: number;
	/** Confirmed people: guests who said yes plus their plus-ones. */
	headcount: number;
	/** Everyone on the list (members, excluding plus-ones). */
	total: number;
	/** Dietary tags among guests who have not declined (yes, maybe, pending). Only tags with a count. */
	dietary: Partial<Record<DietaryTag, number>>;
}

export function summariseGuests(guests: readonly GuestSummaryInput[]): GuestSummary {
	const counts: Record<RsvpStatus, number> = { pending: 0, yes: 0, maybe: 0, no: 0 };
	const dietary: Partial<Record<DietaryTag, number>> = {};
	let plusOnes = 0;
	for (const guest of guests) {
		counts[guest.rsvp] += 1;
		if (guest.rsvp === "yes") plusOnes += guest.plusOnes;
		if (guest.rsvp !== "no") {
			for (const tag of guest.dietary) dietary[tag] = (dietary[tag] ?? 0) + 1;
		}
	}
	return { counts, plusOnes, headcount: counts.yes + plusOnes, total: guests.length, dietary };
}

/**
 * One CSV cell: neutralises spreadsheet formulas (a leading = + - @, tab or carriage return gets a `'`
 * prefix) and quotes the value when it contains a comma, quote, line break or edge whitespace.
 */
export function csvCell(value: string | number | null | undefined): string {
	let text = value === null || value === undefined ? "" : String(value);
	if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
	return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
}

/** RFC 4180 CSV (CRLF line endings) from rows of cells. */
export function toCsv(rows: readonly (readonly (string | number | null | undefined)[])[]): string {
	return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
