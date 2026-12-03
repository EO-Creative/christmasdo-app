import { createContext, useContext } from "react";
import type { PartyTab } from "./tabs";
import type { Party, PartyMember } from "./types";

export interface PartyApiInit extends Omit<RequestInit, "body"> {
	/** Serialised as the JSON request body (sets Content-Type). */
	json?: unknown;
	body?: BodyInit | null;
}

export interface PartyContextValue {
	partyId: string;
	party: Party;
	members: PartyMember[];
	/** This browser's membership, or null if it has not joined. Tab components only render once joined. */
	me: PartyMember | null;
	/** True when the caller organises the party: the signed-in organiser account, or (legacy parties) the organiser token. */
	isAdmin: boolean;
	/** True once an organiser account runs the party (organiser links no longer apply). */
	organiserSecured: boolean;
	/** Signed in only: the place this browser joined as, when it differs from the account's `me`. */
	browserMember: PartyMember | null;
	/** This browser's id (sent as X-Browser-Id; also the shortlist voter id). */
	browserId: string;
	/**
	 * fetch() for party APIs: attaches X-Browser-Id and X-Party-Admin, encodes `json`, parses JSON and
	 * throws ApiRequestError (with the server's `{ error }` message and `.status`) on failure.
	 *   const { items } = await api<{ items: Item[] }>(`/api/parties/${partyId}/wishlist`);
	 *   await api(`/api/parties/${partyId}/wishlist`, { method: "POST", json: { title } });
	 */
	api: <T = unknown>(path: string, init?: PartyApiInit) => Promise<T>;
	/** Reloads party, members, me, isAdmin and organiserSecured. */
	refresh: () => Promise<void>;
	/** URL of a tab within this party (`"overview"` → `/p/:id`). */
	tabHref: (tabId: string) => string;
}

export const PartyContext = createContext<PartyContextValue | null>(null);

/** Party data and helpers. Must be used inside <PartyProvider> (i.e. in any party tab). */
export function usePartyContext(): PartyContextValue {
	const value = useContext(PartyContext);
	if (!value) throw new Error("usePartyContext must be used inside <PartyProvider>.");
	return value;
}

/** The current member inside a tab, where joining is guaranteed. */
export function useCurrentMember(): PartyMember {
	const { me } = usePartyContext();
	if (!me) throw new Error("useCurrentMember is only available after joining the party.");
	return me;
}

/** The registered tabs, provided by PartyPage (used by Overview to render "at a glance" cards). */
export const PartyTabsContext = createContext<readonly PartyTab[]>([]);

export function usePartyTabs(): readonly PartyTab[] {
	return useContext(PartyTabsContext);
}
