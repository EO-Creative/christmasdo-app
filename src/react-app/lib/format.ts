/**
 * Pure formatting helpers (no DOM), unit-tested in format.test.mjs.
 *
 * Dates: every party date in the app goes through formatLongDate / formatShortDate / formatDateTime so
 * they read the same everywhere ("Friday 11 December 2026", "Fri 11 Dec", "Friday 11 December 2026 · 19:00").
 * They never depend on the viewer's locale or time zone (a `YYYY-MM-DD` is a calendar date, not an instant).
 * Uppercase eyebrows are done in CSS (text-transform), never by changing the format.
 */
import { formatPollDate, formatPollDateLong, MONTH_SHORT, WEEKDAY_SHORT } from "../../shared/date-poll.ts";

const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses `YYYY-MM-DD` as a local calendar date (not UTC midnight). */
export function parseIsoDate(value: string): Date | undefined {
	const match = isoDatePattern.exec(value);
	if (!match) return undefined;
	const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	return date.getMonth() === Number(match[2]) - 1 ? date : undefined;
}

/** `YYYY-MM-DD` for a local date (e.g. today, for `<input type="date" min>`). */
export function toIsoDate(date: Date): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** "Friday 18 December 2026" (returns the input unchanged when it isn't a valid `YYYY-MM-DD`). */
export function formatLongDate(value: string): string {
	return formatPollDateLong(value);
}

/** "Fri 18 Dec" (returns the input unchanged when it isn't a valid `YYYY-MM-DD`). */
export function formatShortDate(value: string): string {
	return formatPollDate(value);
}

/** "Friday 18 December 2026 · 19:00", or just the long date without a time. */
export function formatDateTime(value: string, time?: string | null): string {
	return time ? `${formatLongDate(value)} · ${time}` : formatLongDate(value);
}

/** A moment (epoch ms) in the viewer's time zone: "Fri 18 Dec · 19:05". */
export function formatTimestamp(epochMs: number): string {
	const date = new Date(epochMs);
	const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	return `${WEEKDAY_SHORT[date.getDay()]} ${date.getDate()} ${MONTH_SHORT[date.getMonth()]} · ${time}`;
}

/** Whole calendar days from `now` (local) until the event date; negative once it has passed. */
export function daysUntil(eventDate: string, now: Date): number | undefined {
	const date = parseIsoDate(eventDate);
	if (!date) return undefined;
	const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	return Math.round((date.getTime() - today.getTime()) / 86_400_000);
}

/** "12 days to go", "Tomorrow!", "It’s party day!", "3 days ago". */
export function countdownLabel(days: number): string {
	if (days > 1) return `${days} days to go`;
	if (days === 1) return "Tomorrow!";
	if (days === 0) return "It’s party day!";
	if (days === -1) return "Yesterday";
	return `${-days} days ago`;
}

/** Formats pence as money: whole amounts without decimals ("£45"), otherwise two ("£45.50"). */
export function formatMoney(pence: number, currency = "GBP", locale = "en-GB"): string {
	const whole = pence % 100 === 0;
	try {
		return new Intl.NumberFormat(locale, {
			style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2,
		}).format(pence / 100);
	} catch {
		return `${(pence / 100).toFixed(whole ? 0 : 2)} ${currency}`;
	}
}

/**
 * Parses a user-typed amount ("45", "45.5", "£1,200.00") into pence.
 * Returns `null` for blank input and `undefined` when invalid.
 */
export function parseMoneyToPence(text: string): number | null | undefined {
	let cleaned = text.trim().replace(/^[£$€]/, "").trim();
	if (!cleaned) return null;
	// Commas are either valid thousands grouping ("1,200.05") or a single decimal mark ("12,50").
	if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) cleaned = cleaned.replace(/,/g, "");
	else if (/^\d+,\d{1,2}$/.test(cleaned)) cleaned = cleaned.replace(",", ".");
	if (!/^\d{1,7}(?:\.\d{1,2})?$/.test(cleaned)) return undefined;
	const [pounds, fraction = ""] = cleaned.split(".");
	return Number(pounds) * 100 + Number(fraction.padEnd(2, "0"));
}

/** Pence to an editable input value: 4500 → "45", 4550 → "45.50". */
export function penceToInput(pence: number | null): string {
	if (pence === null) return "";
	return pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2);
}

/** Up to two initials for an avatar. */
export function initials(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : parts;
	return letters.map((part) => [...part][0] ?? "").join("").toLocaleUpperCase() || "?";
}

/** The currency symbol for an input prefix, e.g. "£". */
export function currencySymbol(currency: string, locale = "en-GB"): string {
	try {
		return new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(0)
			.find((part) => part.type === "currency")?.value ?? currency;
	} catch {
		return currency;
	}
}
