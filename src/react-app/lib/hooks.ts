import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

/** Live result of a CSS media query, e.g. `useMediaQuery("(prefers-reduced-motion: reduce)")`. */
export function useMediaQuery(query: string): boolean {
	const subscribe = useCallback((onChange: () => void) => {
		const list = window.matchMedia(query);
		list.addEventListener("change", onChange);
		return () => list.removeEventListener("change", onChange);
	}, [query]);
	return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/** The current time, refreshed every `intervalMs` (default one minute) for live countdowns. */
export function useNow(intervalMs = 60_000): Date {
	const [now, setNow] = useState(() => new Date());
	useEffect(() => {
		const timer = window.setInterval(() => setNow(new Date()), intervalMs);
		return () => window.clearInterval(timer);
	}, [intervalMs]);
	return now;
}

/** Sets document.title while mounted. */
export function useDocumentTitle(title: string): void {
	useEffect(() => {
		const previous = document.title;
		document.title = title;
		return () => {
			document.title = previous;
		};
	}, [title]);
}
