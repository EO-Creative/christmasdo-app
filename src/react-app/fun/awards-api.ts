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
		// Initial load; the state is set asynchronously once the request resolves.
		// eslint-disable-next-line react-hooks/set-state-in-effect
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

	return { awards, setAwards, loadError, reload: load, mutate };
}
