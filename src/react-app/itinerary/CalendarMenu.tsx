import { useEffect, useRef } from "react";
import type { CalendarLinks } from "./itinerary-data";

/** "Add to calendar" disclosure: .ics download, Google Calendar and a live webcal subscription. */
export function CalendarMenu({ links, fileName, isAdmin }: { links: CalendarLinks | undefined; fileName: string; isAdmin: boolean }) {
	const detailsRef = useRef<HTMLDetailsElement>(null);
	// The <details> only exists once there are links (the party has a date), so re-run when that changes.
	const hasLinks = Boolean(links);

	useEffect(() => {
		const details = detailsRef.current;
		if (!details) return;
		const close = (event: Event) => {
			if (!details.open) return;
			if (event instanceof KeyboardEvent) {
				if (event.key !== "Escape") return;
				details.open = false;
				details.querySelector("summary")?.focus();
				return;
			}
			if (!details.contains(event.target as Node)) details.open = false;
		};
		document.addEventListener("click", close);
		document.addEventListener("keydown", close);
		return () => {
			document.removeEventListener("click", close);
			document.removeEventListener("keydown", close);
		};
	}, [hasLinks]);

	if (!links) {
		return (
			<p className="itinerary-calendar-missing field-hint">
				<span aria-hidden="true">📅 </span>
				{isAdmin ? "Set a party date on the Overview to add this to calendars." : "Calendar links appear once the organiser sets a date."}
			</p>
		);
	}

	return (
		<details className="itinerary-calendar" ref={detailsRef}>
			<summary className="btn btn-secondary btn-sm"><span aria-hidden="true">📅</span> Add to calendar</summary>
			<div className="itinerary-calendar-menu">
				<a className="itinerary-calendar-option" href={links.download} download={fileName}>
					<span aria-hidden="true">⬇️</span>
					<span><strong>Download .ics</strong><small>Apple Calendar, Outlook and most apps</small></span>
				</a>
				<a className="itinerary-calendar-option" href={links.google} target="_blank" rel="noopener noreferrer">
					<span aria-hidden="true">🗓️</span>
					<span><strong>Google Calendar</strong><small>Adds the whole evening (opens in a new tab)</small></span>
				</a>
				<a className="itinerary-calendar-option" href={links.webcal}>
					<span aria-hidden="true">🔔</span>
					<span><strong>Subscribe</strong><small>Stays up to date if the plan changes</small></span>
				</a>
			</div>
		</details>
	);
}
