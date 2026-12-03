import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchMe, signOutRequest, type AccountParty, type AuthUser } from "./auth-api";
import { AuthContext, type AuthContextValue } from "./auth-context";

/** Loads the signed-in account once (GET /api/auth/me) and shares it through {@link AuthContext}. */
export function AuthProvider({ children }: { children: ReactNode }) {
	const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
	const [parties, setParties] = useState<AccountParty[]>([]);

	const refresh = useCallback(async () => {
		try {
			const data = await fetchMe();
			setUser(data.user);
			setParties(data.parties);
		} catch {
			// Offline or the API is down: treat as signed out for now, keep whatever we had.
			setUser((current) => current ?? null);
		}
	}, []);

	useEffect(() => {
		let cancelled = false;
		fetchMe().then((data) => {
			if (cancelled) return;
			setUser(data.user);
			setParties(data.parties);
		}, () => {
			if (!cancelled) setUser((current) => current ?? null);
		});
		return () => {
			cancelled = true;
		};
	}, []);

	const signOut = useCallback(async (everywhere = false) => {
		await signOutRequest(everywhere);
		setUser(null);
		setParties([]);
	}, []);

	const value = useMemo<AuthContextValue>(() => ({ user, parties, refresh, signOut, setUser }), [user, parties, refresh, signOut]);
	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
