/** URL builders for party pages. */

/** `/p/:id` for the overview, `/p/:id/:tab` otherwise. */
export function partyTabHref(partyId: string, tabId: string): string {
	const base = `/p/${encodeURIComponent(partyId)}`;
	return tabId === "overview" ? base : `${base}/${encodeURIComponent(tabId)}`;
}

/** Absolute invite link: anyone with it can view and join the party. */
export function partyInviteUrl(partyId: string): string {
	return new URL(partyTabHref(partyId, "overview"), window.location.origin).href;
}

/**
 * Absolute organiser link: opens organiser controls on another device. Keep private. With `memberId`
 * (the organiser's own member), the other device is linked to that member too, so the organiser is
 * one person on every device rather than a duplicate.
 */
export function organiserUrl(partyId: string, adminToken: string, memberId?: string): string {
	return `${partyInviteUrl(partyId)}#admin=${adminToken}${memberId ? `&member=${encodeURIComponent(memberId)}` : ""}`;
}
