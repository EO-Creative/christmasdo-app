import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
	DEFAULT_START_TIME, durationMinutes, formatDuration, itemLocation, kindEmoji, kindLabels, minutesToTime, scheduleItems,
	type ItineraryItem, type ItineraryItemInput,
} from "../../shared/itinerary.ts";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { formatLongDate } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import { BuildFromVote } from "./BuildFromVote";
import { CalendarMenu } from "./CalendarMenu";
import { ItemForm } from "./ItemForm";
import { calendarLinks, shortlistOptions, useActiveSearch, useItinerary } from "./itinerary-data";
import { describeLeg, walkingLeg } from "./legs";
import "./itinerary.css";

type Panel = { type: "none" } | { type: "add" } | { type: "build" } | { type: "edit"; id: string };

function calendarFileName(name: string): string {
	return `${name.replace(/[^\w -]+/g, "").trim().replace(/\s+/g, "-").toLowerCase().slice(0, 60) || "christmas-do"}.ics`;
}

/** "Run of the night": the timed plan, walking legs, calendar links and organiser editing. */
export function ItineraryTab() {
	const { party, partyId, api, isAdmin, browserId, tabHref } = usePartyContext();
	const { state, limit, reload, setItems } = useItinerary(api, partyId);
	const search = useActiveSearch(api, party.activeSearchId, browserId);
	const [panel, setPanel] = useState<Panel>({ type: "none" });
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const rootRef = useRef<HTMLDivElement>(null);
	/** CSS selectors to try, in order, for the element that should get focus after the next render. */
	const pendingFocus = useRef<string[] | null>(null);
	/** Increments per reorder request so only the latest response is applied. */
	const orderRequest = useRef(0);

	const items = useMemo(() => state.status === "ready" ? state.data : [], [state]);
	const scheduled = useMemo(() => scheduleItems(items, party.startTime), [items, party.startTime]);
	const options = useMemo(() => search.status === "ready" ? shortlistOptions(search.data) : [], [search]);
	const links = calendarLinks(party, items);
	const atLimit = items.length >= limit;
	const lastEnd = scheduled.length ? scheduled[scheduled.length - 1] : undefined;
	const nextStart = lastEnd ? minutesToTime(lastEnd.endOffset ?? lastEnd.startOffset + 60) : party.startTime ?? DEFAULT_START_TIME;
	const anyLegs = scheduled.some((entry, index) => index > 0 && walkingLeg(scheduled[index - 1].item, entry.item));

	// Moves keyboard focus after panels open/close, items move or items are removed.
	useLayoutEffect(() => {
		const selectors = pendingFocus.current;
		if (!selectors || !rootRef.current) return;
		pendingFocus.current = null;
		for (const selector of selectors) {
			const element = rootRef.current.querySelector<HTMLElement>(selector);
			if (element && !(element instanceof HTMLButtonElement && element.disabled)) {
				element.focus();
				return;
			}
		}
	}, [items, panel]);

	const focusNext = (...selectors: string[]) => {
		pendingFocus.current = selectors;
	};

	const openPanel = (next: Panel) => {
		setError("");
		focusNext(next.type === "edit" ? `[data-panel="edit-${next.id}"] select` : `[data-panel="${next.type}"] [data-autofocus]`);
		setPanel(next);
	};

	/** Closes the open panel and returns focus to whatever opened it. */
	const closePanel = () => {
		if (panel.type === "edit") focusNext(`[data-edit="${panel.id}"]`);
		else if (panel.type !== "none") focusNext(`[data-trigger="${panel.type}"]`, `[data-trigger="build"]`);
		setPanel({ type: "none" });
	};

	const addItem = async (input: ItineraryItemInput) => {
		const { item } = await api<{ item: ItineraryItem }>(`/api/parties/${partyId}/itinerary`, { method: "POST", json: input });
		setItems([...items, item]);
		closePanel();
		setStatus(`Added “${item.title}”.`);
	};

	const editItem = async (id: string, input: ItineraryItemInput) => {
		const { item } = await api<{ item: ItineraryItem }>(`/api/parties/${partyId}/itinerary/${id}`, { method: "PATCH", json: input });
		setItems(items.map((candidate) => candidate.id === id ? item : candidate));
		closePanel();
		setStatus(`Saved “${item.title}”.`);
	};

	const replacePlan = async (proposal: ItineraryItemInput[]) => {
		const data = await api<{ items: ItineraryItem[] }>(`/api/parties/${partyId}/itinerary`, { method: "PUT", json: { items: proposal } });
		setItems(data.items);
		closePanel();
		setStatus("Plan saved. Here’s the run of the night!");
	};

	const move = async (index: number, direction: "up" | "down") => {
		const target = direction === "up" ? index - 1 : index + 1;
		if (target < 0 || target >= items.length) return;
		const snapshot = items;
		const reordered = [...items];
		[reordered[index], reordered[target]] = [reordered[target], reordered[index]];
		const request = ++orderRequest.current;
		focusNext(`[data-move="${items[index].id}:${direction}"]`, `[data-move="${items[index].id}:${direction === "up" ? "down" : "up"}"]`);
		setItems(reordered); // optimistic
		setError("");
		setStatus(`Moved “${items[index].title}” ${direction === "up" ? "earlier" : "later"}.`);
		try {
			const data = await api<{ items: ItineraryItem[] }>(`/api/parties/${partyId}/itinerary/order`, {
				method: "PUT", json: { ids: reordered.map((item) => item.id) },
			});
			if (request === orderRequest.current) setItems(data.items);
		} catch (caught) {
			if (request !== orderRequest.current) return; // a newer move superseded this one
			setItems(snapshot);
			setStatus("");
			setError(errorMessage(caught, "Could not reorder the plan."));
			void reload();
		}
	};

	const remove = async (item: ItineraryItem, index: number) => {
		if (!window.confirm(`Remove “${item.title}” from the plan?`)) return;
		const snapshot = items;
		const neighbour = items[index + 1] ?? items[index - 1];
		focusNext(...(neighbour ? [`[data-item-title="${neighbour.id}"]`] : []), "#itinerary-empty-heading", "#itinerary-heading");
		setItems(items.filter((candidate) => candidate.id !== item.id)); // optimistic
		setError("");
		try {
			await api(`/api/parties/${partyId}/itinerary/${item.id}`, { method: "DELETE" });
			setStatus(`Removed “${item.title}”.`);
		} catch (caught) {
			setItems(snapshot);
			setError(errorMessage(caught, "Could not remove that item."));
			void reload();
		}
	};

	if (state.status === "loading") return <p className="loading-card" role="status">Checking the run of the night…</p>;
	if (state.status === "error") {
		return (
			<div className="alert alert-error" role="alert">
				<p>{state.message}</p>
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>Try again</button>
			</div>
		);
	}

	return (
		<div className="itinerary-tab" ref={rootRef}>
			<header className="itinerary-head">
				<div>
					<p className="eyebrow">{party.eventDate ? formatLongDate(party.eventDate) : "Date to be decided"}</p>
					<h2 className="itinerary-heading" id="itinerary-heading" tabIndex={-1}>Run of the night</h2>
					{items.length > 0 && (
						<p className="itinerary-sub">
							{items.length} {items.length === 1 ? "stop" : "stops"} · from {minutesToTime(scheduled[0].startOffset)}
						</p>
					)}
				</div>
				<div className="itinerary-head-actions itinerary-no-print">
					<CalendarMenu links={links} fileName={calendarFileName(party.name)} isAdmin={isAdmin} />
					{items.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={() => window.print()}><span aria-hidden="true">🖨️</span> Print</button>}
				</div>
			</header>

			{isAdmin && panel.type === "none" && (
				<div className="cluster itinerary-no-print itinerary-admin-bar">
					<button type="button" className="btn btn-festive" data-trigger="build" onClick={() => openPanel({ type: "build" })}>
						<span aria-hidden="true">🗳️</span> Build from the vote
					</button>
					<button type="button" className="btn btn-secondary" data-trigger="add" onClick={() => openPanel({ type: "add" })} disabled={atLimit}
						aria-describedby={atLimit ? "itinerary-limit-hint" : undefined}>
						<span aria-hidden="true">＋</span> Add item
					</button>
					{atLimit && <p className="field-hint" id="itinerary-limit-hint">The plan is full ({limit} items). Remove one to add more.</p>}
				</div>
			)}

			{isAdmin && panel.type === "build" && (
				<div className="itinerary-no-print" data-panel="build">
					<BuildFromVote search={search} partyStart={party.startTime} existingCount={items.length} venuesHref={tabHref("venues")}
						onSave={replacePlan} onClose={closePanel} />
				</div>
			)}

			{isAdmin && panel.type === "add" && (
				<section className="card itinerary-no-print" aria-labelledby="itinerary-add-heading" data-panel="add">
					<h2 id="itinerary-add-heading" tabIndex={-1} data-autofocus>Add to the plan</h2>
					<ItemForm defaultStart={nextStart} options={options} optionsLoading={search.status === "loading"} submitLabel="Add item"
						onSubmit={addItem} onCancel={closePanel} />
				</section>
			)}

			<p className="visually-hidden" role="status" aria-live="polite">{status}</p>
			{status && !error && <p className="itinerary-status itinerary-no-print" aria-hidden="true">{status}</p>}
			<p className="field-error itinerary-no-print" role="alert">{error}</p>

			{items.length === 0 ? (
				panel.type === "none" && (
					<div className="empty-state">
						<p className="empty-state-icon" aria-hidden="true">🕰️</p>
						<h2 id="itinerary-empty-heading" tabIndex={-1}>No plan yet</h2>
						{isAdmin ? (
							<p>Shortlist venues and let everyone vote, then build the run of the night from the winners in one click. Or add stops by hand.</p>
						) : (
							<p>The organiser hasn’t set the run of the night yet. Help them decide: shortlist and vote for venues.</p>
						)}
						<Link to={tabHref("venues")} className="btn btn-primary">Go to Venues &amp; voting</Link>
					</div>
				)
			) : (
				<ol className="itinerary-timeline" aria-label="Run of the night">
					{scheduled.map((entry, index) => {
						const { item } = entry;
						const next = scheduled[index + 1];
						const leg = next ? walkingLeg(item, next.item) : undefined;
						const location = itemLocation(item);
						return (
							<li key={item.id} className={`itinerary-item itinerary-kind-${item.kind}`}>
								<div className="itinerary-rail">
									<time className="itinerary-start">{item.startTime}</time>
									{entry.dayOffset > 0 && <span className="pill pill-gold itinerary-nextday" title="After midnight">+1 day</span>}
									<span className="itinerary-end">
										{item.endTime ? <>to {item.endTime}<span className="itinerary-duration">{formatDuration(durationMinutes(item.startTime, item.endTime))}</span></> : "onwards"}
									</span>
								</div>
								<div className="itinerary-dot" aria-hidden="true">{kindEmoji[item.kind]}</div>
								<div className="itinerary-body">
									{panel.type === "edit" && panel.id === item.id ? (
										<div data-panel={`edit-${item.id}`}>
											<ItemForm initial={item} defaultStart={item.startTime} options={options} optionsLoading={search.status === "loading"}
												submitLabel="Save changes" onSubmit={(input) => editItem(item.id, input)} onCancel={closePanel} />
										</div>
									) : (
										<>
											<p className="itinerary-kind">{kindLabels[item.kind]}</p>
											<h3 className="itinerary-title" tabIndex={-1} data-item-title={item.id}>{item.title}</h3>
											{location && (
												<p className="itinerary-venue">
													<span aria-hidden="true">📍 </span>
													{item.lat !== null && item.lon !== null ? (
														<a href={`https://www.openstreetmap.org/?mlat=${item.lat}&mlon=${item.lon}#map=17/${item.lat}/${item.lon}`} target="_blank" rel="noopener noreferrer">
															{location}<span className="visually-hidden"> (map, opens in a new tab)</span>
														</a>
													) : location}
												</p>
											)}
											{item.notes && <p className="itinerary-notes">{item.notes}</p>}
											{entry.outOfOrder && (
												<p className="itinerary-warning">
													<span aria-hidden="true">⚠️ </span>Starts before the previous stop{isAdmin ? ". Move it up, or check the time." : "."}
												</p>
											)}
											{isAdmin && (
												<div className="itinerary-controls itinerary-no-print">
													<button type="button" className="btn btn-ghost btn-sm" data-move={`${item.id}:up`} disabled={index === 0}
														onClick={() => void move(index, "up")} aria-label={`Move “${item.title}” earlier`}>
														<span aria-hidden="true">↑</span>
													</button>
													<button type="button" className="btn btn-ghost btn-sm" data-move={`${item.id}:down`} disabled={index === items.length - 1}
														onClick={() => void move(index, "down")} aria-label={`Move “${item.title}” later`}>
														<span aria-hidden="true">↓</span>
													</button>
													<button type="button" className="btn btn-ghost btn-sm" data-edit={item.id} onClick={() => openPanel({ type: "edit", id: item.id })}
														aria-label={`Edit “${item.title}”`}>Edit</button>
													<button type="button" className="btn btn-ghost btn-sm itinerary-delete" onClick={() => void remove(item, index)}
														aria-label={`Remove “${item.title}”`}>Remove</button>
												</div>
											)}
										</>
									)}
								</div>
								{leg && (
									<div className="itinerary-leg">
										<span className="itinerary-leg-icon" aria-hidden="true">🚶</span>
										<span className="itinerary-leg-text"><span className="visually-hidden">Walk to the next stop: </span>{describeLeg(leg)}</span>
										<a className="itinerary-leg-link itinerary-no-print" href={leg.directionsUrl} target="_blank" rel="noopener noreferrer">
											Directions<span className="visually-hidden"> on OpenStreetMap (opens in a new tab)</span> <span aria-hidden="true">↗</span>
										</a>
									</div>
								)}
							</li>
						);
					})}
				</ol>
			)}
			{anyLegs && <p className="field-hint itinerary-caveat">Walking times are estimates from straight-line distance, not routed journeys. Check directions before you set off.</p>}
		</div>
	);
}
