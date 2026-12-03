import { useCallback, useEffect, useState } from "react";
import type { DietaryTag, GuestSummary, RsvpStatus } from "../../shared/guests.ts";
import { errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";

/** Mirrors GuestDto in src/worker/routes/guests.ts. */
export interface Guest {
	id: string;
	name: string;
	rsvp: RsvpStatus;
	plusOnes: number;
	dietary: DietaryTag[];
	rsvpUpdatedAt: number | null;
	onApp: boolean;
	isMe: boolean;
	addedByOrganiser: boolean;
	dietaryNotes?: string | null;
	accessibilityNotes?: string | null;
	/** Own view only: notes the organiser recorded, which are hidden from the guest. */
	organiserNoted?: GuestNoteKind[];
	/** Organiser only: a device-less name anyone can pick from the invite link. */
	claimable?: boolean;
}

export type GuestNoteKind = "dietary" | "accessibility";

export interface GuestListResponse {
	guests: Guest[];
	summary: GuestSummary;
	canSeeNotes: boolean;
}

/** Body of PUT /guests/me, PUT /guests/:id and POST /guests (name only for the organiser). */
export interface GuestUpdate {
	name?: string;
	rsvp?: RsvpStatus;
	plusOnes?: number;
	dietary?: DietaryTag[];
	dietaryNotes?: string | null;
	accessibilityNotes?: string | null;
}

export const rsvpIcons: Record<RsvpStatus, string> = { yes: "🎉", maybe: "🤔", no: "🙁", pending: "⏳" };

export const guestsPath = (partyId: string) => `/api/parties/${encodeURIComponent(partyId)}/guests`;

type GuestListState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "ready"; data: GuestListResponse };

/** Loads the guest list; `reload()` refetches, `setData()` applies optimistic changes. */
export function useGuestList() {
	const { api, partyId } = usePartyContext();
	const [state, setState] = useState<GuestListState>({ status: "loading" });

	const reload = useCallback(async () => {
		try {
			const data = await api<GuestListResponse>(guestsPath(partyId));
			setState({ status: "ready", data });
		} catch (caught) {
			setState((current) => current.status === "ready" ? current : { status: "error", message: errorMessage(caught, "Could not load the guest list.") });
		}
	}, [api, partyId]);

	useEffect(() => {
		let active = true;
		api<GuestListResponse>(guestsPath(partyId))
			.then((data) => { if (active) setState({ status: "ready", data }); })
			.catch((caught) => { if (active) setState({ status: "error", message: errorMessage(caught, "Could not load the guest list.") }); });
		return () => {
			active = false;
		};
	}, [api, partyId]);

	const setData = useCallback((update: (data: GuestListResponse) => GuestListResponse) => {
		setState((current) => current.status === "ready" ? { status: "ready", data: update(current.data) } : current);
	}, []);

	return { state, reload, setData };
}

export interface Headcount {
	loading: boolean;
	/** Guests who said yes plus their plus-ones; undefined while loading or if it failed to load. */
	confirmed?: number;
}

/**
 * Confirmed headcount for other features (e.g. the venue finder's default group size).
 * One small fetch of the guest summary; never throws.
 */
export function useHeadcount(): Headcount {
	const { api, partyId } = usePartyContext();
	const [headcount, setHeadcount] = useState<Headcount>({ loading: true });

	useEffect(() => {
		let active = true;
		api<GuestListResponse>(guestsPath(partyId))
			.then((data) => { if (active) setHeadcount({ loading: false, confirmed: data.summary.headcount }); })
			.catch(() => { if (active) setHeadcount({ loading: false }); });
		return () => {
			active = false;
		};
	}, [api, partyId]);

	return headcount;
}
