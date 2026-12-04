/** Pure helpers for "More about this venue" (VenueMoreDetails.tsx). */
import { PRICE_REPORT_MAX_PENCE, PRICE_REPORT_MIN_PENCE, type VenueDescriptionSource } from "../../shared/venue-details.ts";
import { formatPounds } from "../../shared/venue-profile.ts";

/**
 * "32.50", "£32.5", " 40 " → integer pence, or an error message. Accepts at most two decimal places and
 * the bounds of an organiser price report (£1–£1,000).
 */
export function parsePoundsToPence(input: string): { pence: number } | { error: string } {
	const text = input.trim().replace(/^£\s*/, "").replace(/,/g, "");
	if (!text) return { error: "Enter what you paid per head." };
	if (!/^\d{1,5}(?:\.\d{1,2})?$/.test(text)) return { error: "Enter an amount in pounds, like 35 or 32.50." };
	const [pounds, fraction = ""] = text.split(".");
	const pence = Number(pounds) * 100 + Number(fraction.padEnd(2, "0"));
	if (!Number.isSafeInteger(pence) || pence < PRICE_REPORT_MIN_PENCE || pence > PRICE_REPORT_MAX_PENCE) {
		return { error: `Enter an amount between ${formatPounds(PRICE_REPORT_MIN_PENCE)} and ${formatPounds(PRICE_REPORT_MAX_PENCE)} per head.` };
	}
	return { pence };
}

/** Pence as an editable pounds string: 3250 → "32.50", 4000 → "40". */
export function penceToPoundsInput(pence: number): string {
	return pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2);
}

const descriptionLabels: Record<VenueDescriptionSource, string> = {
	profile: "From the venue",
	osm: "From OpenStreetMap",
	website: "From the venue’s website",
	wikipedia: "From Wikipedia",
	ai: "AI summary",
};

export function descriptionSourceLabel(source: VenueDescriptionSource): string {
	return descriptionLabels[source] ?? "";
}

/** The URL when it is an absolute http(s) URL, else undefined (never javascript: or data:). */
export function safeExternalUrl(value: unknown): string | undefined {
	if (typeof value !== "string" || value.length > 2000) return undefined;
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/** "120 seated · 200 standing", or "Up to 150 people" when only a total is known. */
export function formatCapacity(capacity: { seated?: number; standing?: number; total?: number } | undefined): string {
	if (!capacity) return "";
	const count = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
	const seated = count(capacity.seated);
	const standing = count(capacity.standing);
	const parts = [seated ? `${seated} seated` : "", standing ? `${standing} standing` : ""].filter(Boolean);
	if (parts.length) return parts.join(" · ");
	const total = count(capacity.total);
	return total ? `Up to ${total} people` : "";
}
