import { createContext, useContext } from "react";
import type { AccountParty, AuthUser } from "./auth-api";

export interface AuthContextValue {
	/** `undefined` while the first /api/auth/me request is in flight; `null` when signed out. */
	user: AuthUser | null | undefined;
	/** Parties the account organises or has joined (from /api/auth/me). */
	parties: AccountParty[];
	/** Re-reads /api/auth/me (after signing in, editing the profile, creating a party…). */
	refresh: () => Promise<void>;
	/** Ends this session (or every session) and clears the user. */
	signOut: (everywhere?: boolean) => Promise<void>;
	/** Replaces the user locally (e.g. right after verifying a link). */
	setUser: (user: AuthUser | null) => void;
}

export const AuthContext = createContext<AuthContextValue>({
	user: null,
	parties: [],
	refresh: async () => {},
	signOut: async () => {},
	setUser: () => {},
});

/** The signed-in account. Available everywhere inside <AuthProvider> (App). */
export function useAuth(): AuthContextValue {
	return useContext(AuthContext);
}
