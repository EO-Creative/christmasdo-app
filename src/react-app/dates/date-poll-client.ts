/** Small client-only helpers for the date poll UI. Pure logic lives in src/shared/date-poll.ts. */
import type { DateAnswer, DateOptionInput } from "../../shared/date-poll.ts";
import { getAdminToken } from "../lib/storage";

export const datesPath = (partyId: string) => `/api/parties/${encodeURIComponent(partyId)}/dates`;

/** optionId → answer, or null to clear it (the PUT /answers body). */
export type PendingAnswers = Record<string, DateAnswer | null>;

/**
 * Fire-and-forget PUT of my answers that the browser completes even if the page is being hidden,
 * closed or killed (`keepalive`). Sends the same identity headers as the party `api()` helper.
 */
export function putAnswersKeepalive(partyId: string, browserId: string, answers: PendingAnswers): void {
	const headers: Record<string, string> = { "Content-Type": "application/json", "X-Browser-Id": browserId };
	const adminToken = getAdminToken(partyId);
	if (adminToken) headers["X-Party-Admin"] = adminToken;
	try {
		void fetch(`${datesPath(partyId)}/answers`, {
			method: "PUT", headers, body: JSON.stringify({ answers }), keepalive: true,
		}).catch(() => undefined);
	} catch {
		// Best effort only: the normal save path retries when the page is visible again.
	}
}

export const answerSymbols: Record<DateAnswer, string> = { yes: "✓", maybe: "~", no: "✗" };
export const answerLabels: Record<DateAnswer, string> = { yes: "Yes", maybe: "Maybe", no: "No" };

/** "From 19:00 · After work" (empty when neither is set). */
export function describeOptionTime(option: Pick<DateOptionInput, "startTime" | "label">): string {
	return [option.startTime ? `From ${option.startTime}` : "", option.label ?? ""].filter(Boolean).join(" · ");
}

/** "Priya", "Priya and Tom", "Priya, Tom and 3 others". */
export function joinNames(names: readonly string[], max = 3): string {
	if (names.length <= 1) return names[0] ?? "";
	if (names.length <= max) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
	const rest = names.length - (max - 1);
	return `${names.slice(0, max - 1).join(", ")} and ${rest} others`;
}

/** Epoch ms → value for `<input type="datetime-local">` in the viewer's local time. */
export function toDateTimeLocal(ms: number): string {
	const date = new Date(ms);
	const pad = (value: number) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `<input type="datetime-local">` value (local time) → epoch ms, or undefined when invalid. */
export function fromDateTimeLocal(value: string): number | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
	if (!match) return undefined;
	const [year, month, day, hours, minutes] = match.slice(1).map(Number);
	const time = new Date(year, month - 1, day, hours, minutes).getTime();
	return Number.isFinite(time) ? time : undefined;
}
