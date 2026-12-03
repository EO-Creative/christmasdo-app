/** Data hooks and link builders for the itinerary tab and overview card. */
import { useCallback, useEffect, useState } from "react";
import { googleCalendarUrl, publicOrigin } from "../../shared/ics.ts";
import { VOTE_CATEGORY_ORDER, type ItineraryItem, type VoteCategory } from "../../shared/itinerary.ts";
import { errorMessage } from "../lib/api";
import { partyTabHref } from "../party/links";
import type { PartyContextValue } from "../party/party-context";
import type { Party } from "../party/types";
import type { SharedSearchResponse, Venue } from "../venues/types";
import { venueTypeLabels } from "../venues/venue-helpers";

export interface ItineraryResponse {
	items: ItineraryItem[];
	limit: number;
}

type LoadState<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; data: T };

/** Loads the party's itinerary. `setItems` allows optimistic updates. */
export function useItinerary(api: PartyContextValue["api"], partyId: string) {
	const [state, setState] = useState<LoadState<ItineraryItem[]>>({ status: "loading" });
	const [limit, setLimit] = useState(25);

	const reload = useCallback(async () => {
		try {
			const data = await api<ItineraryResponse>(`/api/parties/${partyId}/itinerary`);
			setState({ status: "ready", data: data.items });
			setLimit(data.limit);
		} catch (caught) {
			setState((current) => current.status === "ready" ? current : { status: "error", message: errorMessage(caught, "Could not load the plan.") });
		}
	}, [api, partyId]);

	useEffect(() => {
		void reload();
	}, [reload]);

	const setItems = useCallback((items: ItineraryItem[]) => setState({ status: "ready", data: items }), []);
	return { state, limit, reload, setItems };
}

/** A shortlisted venue the organiser can pick for an item. */
export interface ShortlistOption {
	venueId: string;
	category: VoteCategory;
	name: string;
	address: string | null;
	lat: number | null;
	lon: number | null;
	votes: number;
	label: string;
}

function addressOf(venue: Venue): string | null {
	const address = venue.address || [
		[venue.tags["addr:housenumber"], venue.tags["addr:street"]].filter(Boolean).join(" "),
		venue.tags["addr:city"],
		venue.tags["addr:postcode"],
	].filter(Boolean).join(", ");
	return address ? address.slice(0, 300) : null;
}

/** Shortlisted venues of the shared search, grouped by category (a venue may appear in several). */
export function shortlistOptions(search: SharedSearchResponse): ShortlistOption[] {
	return VOTE_CATEGORY_ORDER.flatMap((category) => search.shortlist.flatMap((entry): ShortlistOption[] => {
		const venue = search.snapshot.results[category]?.find((candidate) => candidate.id === entry.venueId);
		if (!venue) return [];
		const lat = venue.lat ?? venue.center?.lat ?? null;
		const lon = venue.lon ?? venue.center?.lon ?? null;
		const name = (venue.tags.name?.trim() || "Unnamed venue").slice(0, 200);
		const votes = entry.votes[category] ?? 0;
		return [{
			venueId: venue.id, category, name, address: addressOf(venue), lat, lon, votes,
			label: `${name} · ${venueTypeLabels[category]} · ${votes} ${votes === 1 ? "vote" : "votes"}`,
		}];
	}).sort((first, second) => second.votes - first.votes));
}

/** Loads the party's active shared search (shortlist + votes), if it has one. */
export function useActiveSearch(api: PartyContextValue["api"], searchId: string | null, browserId: string) {
	const [state, setState] = useState<{ searchId: string; data?: SharedSearchResponse; error?: string }>();
	useEffect(() => {
		if (!searchId) return;
		let active = true;
		api<SharedSearchResponse>(`/api/searches/${encodeURIComponent(searchId)}?voterId=${encodeURIComponent(browserId)}`)
			.then((data) => { if (active) setState({ searchId, data }); })
			.catch((caught) => { if (active) setState({ searchId, error: errorMessage(caught, "Could not load the shortlist.") }); });
		return () => {
			active = false;
		};
	}, [api, browserId, searchId]);
	if (!searchId) return { status: "none" as const };
	if (state?.searchId !== searchId) return { status: "loading" as const };
	if (state.error || !state.data) return { status: "error" as const, message: state.error ?? "Could not load the shortlist." };
	return { status: "ready" as const, data: state.data };
}

export interface CalendarLinks {
	download: string;
	google: string;
	webcal: string;
}

/** Links for "Add to calendar", or undefined when the party has no date yet. */
export function calendarLinks(party: Party, items: readonly ItineraryItem[]): CalendarLinks | undefined {
	if (!party.eventDate) return undefined;
	const path = `/api/parties/${encodeURIComponent(party.id)}/itinerary/calendar.ics`;
	const origin = publicOrigin(window.location.href);
	return {
		download: `${path}?download=1`,
		google: googleCalendarUrl({ party: { ...party, eventDate: party.eventDate }, items, partyUrl: `${origin}${partyTabHref(party.id, "overview")}` }),
		webcal: `${origin.replace(/^https?:/, "webcal:")}${path}`,
	};
}
