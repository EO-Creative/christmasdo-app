import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAuth } from "../auth/auth-context";
import { Link } from "../components/Link";
import { ApiRequestError, errorMessage, requestJson } from "../lib/api";
import { consumeAdminHash, getAdminToken, getBrowserId, rememberAccountParty, rememberParty } from "../lib/storage";
import { partyTabHref } from "./links";
import { PartyContext, type PartyApiInit, type PartyContextValue } from "./party-context";
import type { PartyResponse } from "./types";

type LoadState =
	| { status: "loading" }
	| { status: "error"; message: string; notFound: boolean }
	| { status: "ready"; data: PartyResponse };

/** Loads a party and provides {@link PartyContext}; renders loading and error states itself. */
export function PartyProvider({ partyId, children }: { partyId: string; children: ReactNode }) {
	const [state, setState] = useState<LoadState>({ status: "loading" });
	// Reload when the account changes (signing in recognises your membership on this device).
	const { user } = useAuth();
	const userId = user === undefined ? undefined : user?.id ?? null;
	const browserId = useMemo(() => getBrowserId(), []);
	// Member id from an organiser link (`#admin=…&member=…`): link this device to it once loaded.
	const pendingDeviceMember = useRef<string | undefined>(undefined);

	const api = useCallback(<T,>(path: string, init: PartyApiInit = {}): Promise<T> => {
		const { json, headers, ...rest } = init;
		const merged = new Headers(headers);
		merged.set("X-Browser-Id", browserId);
		const adminToken = getAdminToken(partyId);
		if (adminToken) merged.set("X-Party-Admin", adminToken);
		if (json !== undefined) merged.set("Content-Type", "application/json");
		return requestJson<T>(path, { ...rest, headers: merged, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });
	}, [browserId, partyId]);

	const refresh = useCallback(async () => {
		try {
			let data = await api<PartyResponse>(`/api/parties/${encodeURIComponent(partyId)}`);
			const linkTo = pendingDeviceMember.current;
			pendingDeviceMember.current = undefined;
			if (linkTo && data.isAdmin && !data.me && data.members.some((member) => member.id === linkTo)) {
				try {
					await api(`/api/parties/${encodeURIComponent(partyId)}/members/${encodeURIComponent(linkTo)}/devices`, { method: "POST" });
					data = await api<PartyResponse>(`/api/parties/${encodeURIComponent(partyId)}`);
				} catch {
					// Not fatal: the join prompt lets the organiser pick who they are.
				}
			}
			setState({ status: "ready", data });
			rememberParty({ id: data.party.id, name: data.party.name, eventDate: data.party.eventDate });
			// After signing out this browser forgets account-linked places; remember to suggest signing in.
			if (data.me?.hasAccount) rememberAccountParty(data.party.id);
		} catch (error) {
			// Keep showing loaded data if a background refresh fails.
			setState((current) => current.status === "ready" ? current : {
				status: "error",
				message: errorMessage(error, "Could not load this party."),
				notFound: error instanceof ApiRequestError && (error.status === 404 || error.status === 400),
			});
		}
	}, [api, partyId]);

	useEffect(() => {
		const memberFromLink = consumeAdminHash(partyId);
		if (memberFromLink) pendingDeviceMember.current = memberFromLink;
		setState({ status: "loading" });
	}, [partyId]);

	useEffect(() => {
		// Wait for the account check so a signed-in member isn't shown the join prompt first.
		if (userId === undefined) return;
		void refresh();
	}, [refresh, userId]);

	useEffect(() => {
		const onVisible = () => {
			if (document.visibilityState === "visible") void refresh();
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => document.removeEventListener("visibilitychange", onVisible);
	}, [partyId, refresh]);

	const tabHref = useCallback((tabId: string) => partyTabHref(partyId, tabId), [partyId]);
	const value = useMemo<PartyContextValue | null>(() => state.status !== "ready" ? null : {
		partyId,
		party: state.data.party,
		members: state.data.members,
		me: state.data.me,
		isAdmin: state.data.isAdmin,
		organiserSecured: state.data.organiserSecured,
		browserMember: state.data.browserMember ?? null,
		browserId,
		api,
		refresh,
		tabHref,
	}, [state, partyId, browserId, api, refresh, tabHref]);

	if (state.status === "loading") {
		return <div className="page"><p className="loading-card" role="status">Unwrapping your party…</p></div>;
	}
	if (state.status === "error" || !value) {
		const notFound = state.status === "error" && state.notFound;
		return (
			<div className="page">
				<div className="card empty-state" role="alert">
					<p className="empty-state-icon" aria-hidden="true">{notFound ? "🎁" : "☃️"}</p>
					<h1>{notFound ? "We couldn’t find that party" : "Something went wrong"}</h1>
					<p>{notFound ? "Check the invite link, or ask the organiser to send it again." : state.status === "error" ? state.message : ""}</p>
					<div className="cluster cluster-center">
						{!notFound && <button type="button" className="btn btn-primary" onClick={() => { setState({ status: "loading" }); void refresh(); }}>Try again</button>}
						<Link to="/" className="btn btn-secondary">Go to Christmas Do</Link>
					</div>
				</div>
			</div>
		);
	}
	return <PartyContext.Provider value={value}>{children}</PartyContext.Provider>;
}
