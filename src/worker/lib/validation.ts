import { apiError } from "./http.ts";

const uuidV4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True for a random (version 4) UUID such as `crypto.randomUUID()` produces. Used for every public id. */
export function isValidUuid(value: unknown): value is string {
	return typeof value === "string" && uuidV4.test(value);
}

/** Historical name used by the shared-search routes; identical to {@link isValidUuid}. */
export const isValidShareId = (value: string): boolean => isValidUuid(value);

/** True if the text contains C0/C1 control characters (newlines and tabs are allowed when `multiline`). */
export function hasControlCharacters(text: string, multiline = false): boolean {
	for (const character of text) {
		const code = character.codePointAt(0) ?? 0;
		if (multiline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue;
		if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return true;
	}
	return false;
}

interface TextOptions {
	/** Maximum length in UTF-16 code units after trimming. */
	max: number;
	/** Allow tabs and line breaks (for notes and descriptions). */
	multiline?: boolean;
}

/**
 * Validates a required, user-supplied string. Trims it, rejects blank text, control characters and
 * over-long values, and throws a 400 `{ error }` response naming `label` when invalid.
 */
export function requiredText(value: unknown, label: string, { max, multiline = false }: TextOptions): string {
	if (typeof value !== "string") throw apiError(400, `${label} is required.`);
	const text = value.trim();
	if (!text) throw apiError(400, `${label} is required.`);
	if (text.length > max) throw apiError(400, `${label} must be ${max} characters or fewer.`);
	if (hasControlCharacters(text, multiline)) throw apiError(400, `${label} contains unsupported characters.`);
	return text;
}

/** Like {@link requiredText}, but `undefined`, `null` and blank strings become `null`. */
export function optionalText(value: unknown, label: string, options: TextOptions): string | null {
	if (value === undefined || value === null || (typeof value === "string" && !value.trim())) return null;
	return requiredText(value, label, options);
}

/** A real calendar date in `YYYY-MM-DD` form between 2000 and 2100. */
export function isValidIsoDate(value: unknown): value is string {
	if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const [year, month, day] = value.split("-").map(Number);
	if (year < 2000 || year > 2100) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/** A 24-hour `HH:MM` time. */
export function isValidTime(value: unknown): value is string {
	return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

export function isLatitude(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= -90 && value <= 90;
}

export function isLongitude(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= -180 && value <= 180;
}
