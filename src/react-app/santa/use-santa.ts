import { useCallback, useEffect, useState } from "react";
import type { SantaStateDto } from "../../shared/secret-santa.ts";
import { errorMessage } from "../lib/api";
import { usePartyContext, type PartyApiInit } from "../party/party-context";

export interface SantaHook {
	state: SantaStateDto | undefined;
	loadError: string;
	/** Runs a mutation (`/santa<path>`); on success the response's `state` replaces the current one. Throws on failure. */
	mutate: (path: string, init: PartyApiInit) => Promise<SantaStateDto>;
	reload: () => Promise<void>;
}

/** Loads GET /api/parties/:id/santa and keeps it in sync with every mutation's `{ state }` response. */
export function useSanta(): SantaHook {
	const { api, partyId } = usePartyContext();
	const base = `/api/parties/${partyId}/santa`;
	const [state, setState] = useState<SantaStateDto>();
	const [loadError, setLoadError] = useState("");

	const reload = useCallback(async () => {
		try {
			const data = await api<{ state: SantaStateDto }>(base);
			setState(data.state);
			setLoadError("");
		} catch (caught) {
			setLoadError(errorMessage(caught, "Could not load Secret Santa."));
		}
	}, [api, base]);

	useEffect(() => {
		let active = true;
		api<{ state: SantaStateDto }>(base)
			.then((data) => { if (active) setState(data.state); })
			.catch((caught) => { if (active) setLoadError(errorMessage(caught, "Could not load Secret Santa.")); });
		return () => {
			active = false;
		};
	}, [api, base]);

	const mutate = useCallback(async (path: string, init: PartyApiInit) => {
		const data = await api<{ state: SantaStateDto }>(`${base}${path}`, init);
		setState(data.state);
		return data.state;
	}, [api, base]);

	return { state, loadError, mutate, reload };
}

/** Deterministic avatar colour variant (0–3) for a member id, so everyone keeps their colour. */
export function avatarVariant(id: string): number {
	let hash = 0;
	for (const character of id) hash = (hash * 31 + (character.codePointAt(0) ?? 0)) >>> 0;
	return hash % 4;
}
