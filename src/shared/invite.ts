/**
 * Invite helpers shared by the Worker (link-preview meta tags) and the client (Invite tab).
 * Pure functions only: no DOM, no Workers APIs, so node tests can cover them (invite.test.mjs).
 *
 * Privacy: link previews and message templates only ever use the party name, date, time and area.
 * The organiser's notes are opt-in and only reach the client-side invite card / messages.
 */

export const SITE_ORIGIN = "https://christmasdo.app";
export const OG_IMAGE_URL = `${SITE_ORIGIN}/og-default.jpg`;
export const OG_IMAGE_WIDTH = 1200;
export const OG_IMAGE_HEIGHT = 630;
export const OG_IMAGE_ALT = "Christmas Do: plan, vote and RSVP for your office Christmas party";
export const INVITE_TAGLINE = "Plan, vote and RSVP on Christmas Do";

/** The subset of a party an invite may reveal. Never pass notes or admin data here. */
export interface InviteParty {
	id: string;
	name: string;
	eventDate: string | null;
	startTime: string | null;
	areaLabel: string | null;
}

const weekdaysShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const weekdaysLong = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthsLong = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

interface CalendarDate {
	year: number;
	month: number; // 0-11
	day: number;
	weekday: number; // 0 = Sunday
}

/** Parses `YYYY-MM-DD` into calendar parts, independent of the runtime's time zone and locale. */
export function parseInviteDate(value: string | null | undefined): CalendarDate | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
	if (!match) return undefined;
	const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
	const date = new Date(Date.UTC(year, month, day));
	if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return undefined;
	return { year, month, day, weekday: date.getUTCDay() };
}

/** "Fri 12 Dec", or undefined for a missing/invalid date. */
export function formatInviteShortDate(value: string | null | undefined): string | undefined {
	const date = parseInviteDate(value);
	return date && `${weekdaysShort[date.weekday]} ${date.day} ${monthsShort[date.month]}`;
}

/** "Friday 12 December 2026", or undefined for a missing/invalid date. */
export function formatInviteLongDate(value: string | null | undefined): string | undefined {
	const date = parseInviteDate(value);
	return date && `${weekdaysLong[date.weekday]} ${date.day} ${monthsLong[date.month]} ${date.year}`;
}

/** "19:00" → "7pm", "19:30" → "7:30pm", "00:15" → "12:15am". */
export function formatInviteTime(value: string | null | undefined): string | undefined {
	const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value ?? "");
	if (!match) return undefined;
	const hours = Number(match[1]);
	const minutes = match[2];
	const suffix = hours < 12 ? "am" : "pm";
	const hour12 = hours % 12 === 0 ? 12 : hours % 12;
	return `${hour12}${minutes === "00" ? "" : `:${minutes}`}${suffix}`;
}

/** Escapes text for HTML text content and double- or single-quoted attribute values. */
export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

/** Collapses whitespace/control characters and caps length so previews stay tidy. */
export function cleanInviteText(value: string, max = 100): string {
	// eslint-disable-next-line no-control-regex
	const cleaned = value.replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim();
	return cleaned.length > max ? `${cleaned.slice(0, max - 1).trimEnd()}…` : cleaned;
}

/** Absolute invite URL for a party: `<origin>/p/<id>`. */
export function inviteUrl(partyId: string, origin = SITE_ORIGIN): string {
	return `${origin.replace(/\/+$/, "")}/p/${encodeURIComponent(partyId)}`;
}

/** "Fri 12 Dec · 7pm · Manchester" (parts that are not set are left out; "" when none are). */
export function inviteWhenWhere(party: Pick<InviteParty, "eventDate" | "startTime" | "areaLabel">, { time = true } = {}): string {
	const parts = [
		formatInviteShortDate(party.eventDate),
		time ? formatInviteTime(party.startTime) : undefined,
		party.areaLabel ? cleanInviteText(party.areaLabel, 80) : undefined,
	];
	return parts.filter(Boolean).join(" · ");
}

export interface InviteMeta {
	title: string;
	ogTitle: string;
	description: string;
	url: string;
	image: string;
	imageAlt: string;
}

/** Link-preview metadata for a party invite page. Uses only name, date and area. */
export function buildInviteMeta(party: InviteParty, origin = SITE_ORIGIN): InviteMeta {
	const name = cleanInviteText(party.name) || "a Christmas party";
	const whenWhere = inviteWhenWhere(party, { time: false });
	return {
		title: `You’re invited: ${name} · Christmas Do`,
		ogTitle: `You're invited: ${name}`,
		description: whenWhere ? `${whenWhere} · ${INVITE_TAGLINE}` : INVITE_TAGLINE,
		url: inviteUrl(party.id, origin),
		image: OG_IMAGE_URL,
		imageAlt: OG_IMAGE_ALT,
	};
}

/** The `<title>` and `<meta>` tags for {@link InviteMeta}, every value HTML-escaped. */
export function renderInviteMetaTags(meta: InviteMeta): string {
	const property = (key: string, value: string) => `<meta property="${key}" content="${escapeHtml(value)}" />`;
	const name = (key: string, value: string) => `<meta name="${key}" content="${escapeHtml(value)}" />`;
	return [
		`<title>${escapeHtml(meta.title)}</title>`,
		name("description", meta.description),
		property("og:type", "website"),
		property("og:site_name", "Christmas Do"),
		property("og:title", meta.ogTitle),
		property("og:description", meta.description),
		property("og:url", meta.url),
		property("og:image", meta.image),
		property("og:image:type", "image/jpeg"),
		property("og:image:width", String(OG_IMAGE_WIDTH)),
		property("og:image:height", String(OG_IMAGE_HEIGHT)),
		property("og:image:alt", meta.imageAlt),
		name("twitter:card", "summary_large_image"),
		name("twitter:title", meta.ogTitle),
		name("twitter:description", meta.description),
		name("twitter:image", meta.image),
	].join("\n\t\t");
}

/* ----- Message templates (client: Invite tab) ----- */

export interface InviteMessageInput {
	party: InviteParty;
	url: string;
	/** Organiser's note, included only when they opted in. */
	note?: string;
}

function detailLines(party: InviteParty): string[] {
	const date = formatInviteLongDate(party.eventDate);
	const time = formatInviteTime(party.startTime);
	return [
		`📅 ${date ?? "Date to be decided"}${time ? `, from ${time}` : ""}`,
		`📍 ${party.areaLabel ? cleanInviteText(party.areaLabel, 200) : "Area to be decided"}`,
	];
}

/** A chat message for Slack or Teams (both render *bold* / **bold** sensibly enough as plain text). */
export function buildChatMessage({ party, url, note }: InviteMessageInput): string {
	const lines = [
		`🎄 *You're invited: ${cleanInviteText(party.name)}*`,
		"",
		...detailLines(party),
		...(note ? ["", cleanInviteText(note, 1000)] : []),
		"",
		`Join, vote on venues and RSVP here 👉 ${url}`,
	];
	return lines.join("\n");
}

export interface EmailMessage {
	subject: string;
	body: string;
}

/** Keeps mailto: URLs comfortably under the ~2,000 character limit some mail apps enforce. */
export const MAX_EMAIL_NOTE_CHARS = 300;

export function buildEmailMessage({ party, url, note }: InviteMessageInput): EmailMessage {
	const name = cleanInviteText(party.name);
	const whenWhere = inviteWhenWhere(party, { time: false });
	const subject = `You're invited: ${name}${whenWhere ? ` (${whenWhere})` : ""}`;
	const body = [
		"Hi all,",
		"",
		`You're invited to ${name}! 🎄`,
		"",
		...detailLines(party),
		...(note ? ["", cleanInviteText(note, MAX_EMAIL_NOTE_CHARS)] : []),
		"",
		"Open the link to join the party, suggest and vote on venues, and let us know if you can make it:",
		url,
		"",
		"See you there!",
	].join("\n");
	return { subject, body };
}

/** A `mailto:` URL with RFC 6068 encoding (CRLF line breaks, every reserved character escaped). */
export function buildMailtoUrl(message: EmailMessage, to = ""): string {
	const encode = (value: string) => encodeURIComponent(value.replace(/\r?\n/g, "\r\n"));
	return `mailto:${encodeURIComponent(to)}?subject=${encode(message.subject)}&body=${encode(message.body)}`;
}

/** A WhatsApp share URL (opens the app or web with the text pre-filled). */
export function buildWhatsAppUrl(text: string): string {
	return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
