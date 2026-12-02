import { useCallback, useEffect, useState } from "react";
import { errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import type { PartyMember } from "../party/types";
import type { BudgetResponse } from "./types";

/** Loads the party budget; `reload()` refetches (keeping the current data on screen meanwhile). */
export function useBudget(): { data?: BudgetResponse; error: string; loading: boolean; reload: () => Promise<void> } {
	const { api, partyId } = usePartyContext();
	const [data, setData] = useState<BudgetResponse>();
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(true);

	const reload = useCallback(async () => {
		setLoading(true);
		try {
			setData(await api<BudgetResponse>(`/api/parties/${partyId}/budget`));
			setError("");
		} catch (caught) {
			setError(errorMessage(caught, "Could not load the budget."));
		} finally {
			setLoading(false);
		}
	}, [api, partyId]);

	useEffect(() => {
		let active = true;
		api<BudgetResponse>(`/api/parties/${partyId}/budget`)
			.then((result) => { if (active) { setData(result); setError(""); } })
			.catch((caught) => { if (active) setError(errorMessage(caught, "Could not load the budget.")); })
			.finally(() => { if (active) setLoading(false); });
		return () => {
			active = false;
		};
	}, [api, partyId]);

	return { data, error, loading, reload };
}

/** Member id → display name, with a friendly fallback for people who have left. */
export function memberNamer(members: readonly PartyMember[], meId: string | undefined): (id: string | null, you?: string) => string {
	const names = new Map(members.map((member) => [member.id, member.name]));
	return (id, you = "You") => (id && id === meId ? you : (id && names.get(id)) || "A former guest");
}
