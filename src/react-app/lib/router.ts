/**
 * A tiny pathname router: history.pushState + popstate, read through useSyncExternalStore.
 * Cloudflare serves index.html for unknown paths (`not_found_handling: single-page-application`),
 * so every route below works on a full page load too.
 */
import { useSyncExternalStore } from "react";

const NAVIGATE_EVENT = "christmasdo:navigate";

export type Route =
	| { name: "landing" }
	/** Standalone venue finder: `/venues`, and legacy `/?share=<id>` shared-shortlist links. */
	| { name: "venues" }
	/** `/p/:partyId` (overview) or `/p/:partyId/:tabId`. */
	| { name: "party"; partyId: string; tabId?: string }
	/** `/sign-in?returnTo=…`, `/auth/verify?token=…` (magic link), `/account`. */
	| { name: "sign-in" }
	| { name: "verify" }
	| { name: "account" }
	/**
	 * Venue businesses: `/business` (landing + your venues), `/business/claim?sourceKey=…&placeId=…&name=…`,
	 * `/business/venues/new`, `/business/venues/:venueId` (editor), `/business/admin` (site admins).
	 */
	| { name: "business" }
	| { name: "business-claim" }
	| { name: "business-new-venue" }
	| { name: "business-venue"; venueId: string }
	| { name: "business-admin" }
	| { name: "not-found" };

export function parseRoute(pathname: string, search: string): Route {
	const path = pathname.replace(/\/+$/, "") || "/";
	if (path === "/") return new URLSearchParams(search).get("share") ? { name: "venues" } : { name: "landing" };
	if (path === "/venues") return { name: "venues" };
	if (path === "/sign-in") return { name: "sign-in" };
	if (path === "/auth/verify") return { name: "verify" };
	if (path === "/account") return { name: "account" };
	if (path === "/business") return { name: "business" };
	if (path === "/business/claim") return { name: "business-claim" };
	if (path === "/business/admin") return { name: "business-admin" };
	if (path === "/business/venues/new") return { name: "business-new-venue" };
	const businessVenue = /^\/business\/venues\/([^/]+)$/.exec(path);
	if (businessVenue) return { name: "business-venue", venueId: decodeURIComponent(businessVenue[1]) };
	const party = /^\/p\/([^/]+)(?:\/([^/]+))?$/.exec(path);
	if (party) {
		const partyId = decodeURIComponent(party[1]);
		return party[2] ? { name: "party", partyId, tabId: decodeURIComponent(party[2]) } : { name: "party", partyId };
	}
	return { name: "not-found" };
}

function subscribe(onChange: () => void): () => void {
	window.addEventListener("popstate", onChange);
	window.addEventListener(NAVIGATE_EVENT, onChange);
	return () => {
		window.removeEventListener("popstate", onChange);
		window.removeEventListener(NAVIGATE_EVENT, onChange);
	};
}

const getPath = () => window.location.pathname;
const getSearch = () => window.location.search;

/** The current route; re-renders on navigate() and browser back/forward. */
export function useRoute(): Route {
	const pathname = useSyncExternalStore(subscribe, getPath);
	const search = useSyncExternalStore(subscribe, getSearch);
	return parseRoute(pathname, search);
}

export interface NavigateOptions {
	/** Replace the current history entry instead of pushing a new one. */
	replace?: boolean;
	/** Scroll to the top after navigating (default true for push, false for replace). */
	scroll?: boolean;
}

/** Client-side navigation to a same-origin path. */
export function navigate(to: string, { replace = false, scroll = !replace }: NavigateOptions = {}): void {
	if (replace) window.history.replaceState(null, "", to);
	else window.history.pushState(null, "", to);
	window.dispatchEvent(new Event(NAVIGATE_EVENT));
	if (scroll) window.scrollTo({ top: 0 });
}

/** True for plain left clicks that should be handled client-side (not new-tab/modified clicks). */
export function isPlainLeftClick(event: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; defaultPrevented: boolean }): boolean {
	return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && !event.defaultPrevented;
}
