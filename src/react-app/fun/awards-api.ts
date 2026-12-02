/** Client shapes and data hook for /api/parties/:partyId/awards (mirrors src/worker/routes/awards.ts). */
import { useCallback, useEffect, useRef, useState } from "react";
import type { AwardsPhase } from "../../shared/awards.ts";
import { errorMessage } from "../lib/api";
import { usePartyContext, type PartyApiInit } from "../party/party-context";

export interface AwardWinner {
	memberId: string;
	name: string;
	votes: number;
}

export interface AwardCategory {
	id: string;
	title: string;
	description: string | null;
	emoji: string;
	position: number;
	createdByMemberId: string | null;
	voterCount: number;
	myVote: string | null;
	result: { winners: AwardWinner[]; totalVotes: number } | null;
}

export interface AwardsState {
	phase: AwardsPhase;
	maxCategories: number;
	categories: AwardCategory[];
}

export const awardsPath = (partyId: string, suffix = "") => `/api/parties/${partyId}/awards${suffix}`;

/**
 * Loads the awards state and exposes `mutate`, which sends a request that responds with `{ awards }`
 * and replaces the state. Refetches when the browser tab becomes visible again (votes come in live).
 */
export function useAwards() {
	const { api, partyId } = usePartyContext();
	const [awards, setAwards] = useState<AwardsState>();
	const [loadError, setLoadError] = useState("");
	const latest = useRef(0);

	const load = useCallback(async () => {
		const request = ++latest.current;
		try {
			const data = await api<{ awards: AwardsState }>(awardsPath(partyId));
			if (request === latest.current) {
				setAwards(data.awards);
				setLoadError("");
			}
		} catch (caught) {
			if (request === latest.current) setLoadError(errorMessage(caught, "Could not load the awards."));
		}
	}, [api, partyId]);

	useEffect(() => {
		void load();
		const onVisible = () => {
			if (document.visibilityState === "visible") void load();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => document.removeEventListener("visibilitychange", onVisible);
	}, [load]);

	const mutate = useCallback(async (suffix: string, init: PartyApiInit) => {
		const request = ++latest.current;
		const data = await api<{ awards: AwardsState }>(awardsPath(partyId, suffix), init);
		if (request === latest.current) setAwards(data.awards);
		return data.awards;
	}, [api, partyId]);

	/**
	 * Sends a vote whose effect the caller has already applied optimistically. Responses are not applied
	 * one by one (with votes in several categories in flight, an earlier response could undo a later
	 * optimistic change); instead, once every pending vote has settled, the state is reloaded once.
	 */
	const pendingVotes = useRef(0);
	const sendVote = useCallback(async (suffix: string, init: PartyApiInit) => {
		pendingVotes.current++;
		latest.current++; // ignore any load already in flight
		try {
			await api(awardsPath(partyId, suffix), init);
		} finally {
			pendingVotes.current--;
			if (pendingVotes.current === 0) void load();
		}
	}, [api, partyId, load]);

	return { awards, setAwards, loadError, reload: load, mutate, sendVote };
}
