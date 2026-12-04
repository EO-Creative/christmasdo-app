/**
 * "More about this venue" on a search result (and shortlist) card: a disclosure that lazily loads
 * GET /api/venues/details (description, capacity, price per head, facts and their sources), and, for the
 * party's organiser, a "what did you pay per head?" report (/api/parties/:id/venue-prices).
 * Everything is rendered as text; fetched HTML is never rendered.
 */
import { useCallback, useContext, useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
	formatOrganiserPrice, venueDetailsKey, type PartyPriceReportDto, type VenueDetailsDto,
} from "../../shared/venue-details.ts";
import { isGeoapifyPlaceId } from "../../shared/venue-key.ts";
import { formatPounds, formatPricePerHead } from "../../shared/venue-profile.ts";
import { errorMessage, requestJson } from "../lib/api";
import { PartyContext, type PartyContextValue } from "../party/party-context";
import type { Venue } from "./types";
import {
	descriptionSourceLabel, formatCapacity, parsePoundsToPence, penceToPoundsInput, safeExternalUrl,
} from "./venue-details-utils";
import "./venue-details.css";

/** While the server is still looking ("pending"), ask again with backoff: about 30 s in all. */
const PENDING_RETRY_DELAYS_MS = [2000, 3000, 4000, 6000, 7000, 8000];
const CC_BY_SA_URL = "https://creativecommons.org/licenses/by-sa/4.0/";

type LoadState =
	| { status: "idle" }
	| { status: "loading" }
	| { status: "ready"; data: VenueDetailsDto }
	| { status: "error"; message: string };

export function VenueMoreDetails({ venue }: { venue: Venue }) {
	const venueKey = venueDetailsKey(venue);
	const panelId = useId();
	const [open, setOpen] = useState(false);
	const [state, setState] = useState<LoadState>({ status: "idle" });
	const controllerRef = useRef<AbortController | null>(null);
	const placeId = isGeoapifyPlaceId(venue.id) ? venue.id : undefined;

	useEffect(() => () => controllerRef.current?.abort(), []);

	const load = useCallback(async () => {
		if (!venueKey) return;
		controllerRef.current?.abort();
		const controller = new AbortController();
		controllerRef.current = controller;
		setState({ status: "loading" });
		const params = new URLSearchParams({ key: venueKey, ...(placeId ? { placeId } : {}) });
		try {
			let data: VenueDetailsDto | undefined;
			for (let attempt = 0; attempt <= PENDING_RETRY_DELAYS_MS.length; attempt += 1) {
				if (attempt > 0) {
					await new Promise<void>((resolve, reject) => {
						const timer = window.setTimeout(resolve, PENDING_RETRY_DELAYS_MS[attempt - 1]);
						controller.signal.addEventListener("abort", () => {
							window.clearTimeout(timer);
							reject(new DOMException("Aborted", "AbortError"));
						}, { once: true });
					});
				}
				data = await requestJson<VenueDetailsDto>(`/api/venues/details?${params}`, { signal: controller.signal });
				if (data.status !== "pending") break;
			}
			if (!controller.signal.aborted && data) setState({ status: "ready", data });
		} catch (caught) {
			if (controller.signal.aborted) return;
			setState({ status: "error", message: errorMessage(caught, "Could not load more about this venue.") });
		}
	}, [venueKey, placeId]);

	if (!venueKey) return null;

	const toggle = () => {
		const next = !open;
		setOpen(next);
		// First open loads; re-opening after a failure tries again.
		if (next && (state.status === "idle" || state.status === "error")) void load();
	};

	return (
		<div className="venue-details">
			<button
				type="button"
				className="btn btn-ghost btn-sm venue-details-toggle"
				aria-expanded={open}
				aria-controls={panelId}
				onClick={toggle}
			>
				<span className="venue-details-chevron" aria-hidden="true">{open ? "▾" : "▸"}</span>
				More about this venue
			</button>
			<div id={panelId} className="venue-details-panel" hidden={!open} aria-busy={state.status === "loading"}>
				{(state.status === "loading" || state.status === "idle") && <DetailsSkeleton />}
				{state.status === "error" && (
					<div className="alert alert-error venue-details-error" role="alert">
						<span>{state.message}</span>
						<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>Try again</button>
					</div>
				)}
				{state.status === "ready" && <DetailsBody venue={venue} details={state.data} onRetry={() => void load()} />}
				{open && state.status !== "idle" && <PriceReport venueKey={venueKey} />}
			</div>
		</div>
	);
}

function DetailsSkeleton() {
	return (
		<div className="venue-details-skeleton">
			<p className="visually-hidden" role="status">Loading venue details…</p>
			<span className="venue-details-skeleton-line" aria-hidden="true" />
			<span className="venue-details-skeleton-line" aria-hidden="true" />
			<span className="venue-details-skeleton-line venue-details-skeleton-short" aria-hidden="true" />
		</div>
	);
}

function DetailsBody({ venue, details, onRetry }: { venue: Venue; details: VenueDetailsDto; onRetry: () => void }) {
	// A verified venue's profile description, capacity and price are already on the card.
	const hideProfile = venue.verified === true;
	const description = details.description && !(hideProfile && details.description.source === "profile") ? details.description : null;
	const capacity = details.capacity && !(hideProfile && details.capacity.source === "profile") ? details.capacity : undefined;
	const capacityText = formatCapacity(capacity);
	const price = details.pricePerHead && !(hideProfile && details.pricePerHead.source === "profile") ? details.pricePerHead : undefined;
	const priceText = price ? (price.source === "organisers" ? formatOrganiserPrice(price) : formatPricePerHead(price)) : "";
	const facts = Array.isArray(details.facts) ? details.facts : [];
	const sources = Array.isArray(details.sources) ? details.sources : [];
	const nothing = !description && !capacityText && !priceText && facts.length === 0;
	const attributionUrl = description ? safeExternalUrl(description.attributionUrl) : undefined;

	return (
		<div className="venue-details-body">
			{description && (
				<div className="venue-details-description">
					<p className="venue-details-source">
						{description.source === "ai"
							? <span className="pill pill-gold">AI summary</span>
							: descriptionSourceLabel(description.source)}
					</p>
					<p className="venue-details-text">{description.text}</p>
					{description.source === "ai" && (
						<p className="venue-details-note">Written by AI from map data; check details with the venue.</p>
					)}
					{description.source === "wikipedia" && (
						<p className="venue-details-note">
							{attributionUrl
								? <a href={attributionUrl} target="_blank" rel="noreferrer">Read more on Wikipedia</a>
								: "From Wikipedia"}
							{" · "}
							<a href={CC_BY_SA_URL} target="_blank" rel="noreferrer">CC BY-SA</a>
						</p>
					)}
				</div>
			)}
			{(capacityText || priceText || facts.length > 0) && (
				<dl className="venue-details-facts">
					{capacityText && capacity && (
						<div className="venue-details-fact">
							<dt>Capacity</dt>
							<dd>{capacityText}<span className="venue-details-fact-source"> ({capacity.source === "profile" ? "from the venue" : "OpenStreetMap"})</span></dd>
						</div>
					)}
					{priceText && price && (
						<div className="venue-details-fact">
							<dt>Price per head</dt>
							<dd>{priceText}{price.source === "profile" && <span className="venue-details-fact-source"> (from the venue)</span>}</dd>
						</div>
					)}
					{facts.map((fact) => {
						const url = safeExternalUrl(fact.url);
						return (
							<div className="venue-details-fact" key={fact.key}>
								<dt>{fact.label}</dt>
								<dd>{url ? <a href={url} target="_blank" rel="noreferrer">{fact.value}</a> : fact.value}</dd>
							</div>
						);
					})}
				</dl>
			)}
			{nothing && <p className="venue-details-empty">We couldn’t find more about this venue yet.</p>}
			{details.status !== "ready" && (
				<div className="venue-details-retry">
					<p className="venue-details-note">
						{details.status === "unavailable"
							? "More details aren’t available for this venue right now."
							: details.status === "pending"
								? "We’re still looking this venue up."
								: "Looking up venue details is busy right now."}
					</p>
					<button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>Try again</button>
				</div>
			)}
			{sources.length > 0 && (
				<p className="venue-details-sources">
					Sources:{" "}
					{sources.map((source, index) => {
						const url = safeExternalUrl(source.url);
						return (
							<span key={`${source.label}-${index}`}>
								{index > 0 && ", "}
								{url ? <a href={url} target="_blank" rel="noreferrer">{source.label}</a> : source.label}
							</span>
						);
					})}
				</p>
			)}
		</div>
	);
}

/** Organiser only (inside a party): report what the party paid per head at this venue. */
function PriceReport({ venueKey }: { venueKey: string }) {
	const party = useContext(PartyContext);
	if (!party || !party.isAdmin) return null;
	return <PriceReportForm venueKey={venueKey} partyId={party.partyId} api={party.api} />;
}

type ReportState = { status: "loading" } | { status: "ready"; report: PartyPriceReportDto | null } | { status: "error"; message: string };

function PriceReportForm({ venueKey, partyId, api }: {
	venueKey: string;
	partyId: string;
	api: PartyContextValue["api"];
}) {
	const inputId = useId();
	const errorId = useId();
	const [state, setState] = useState<ReportState>({ status: "loading" });
	const [editing, setEditing] = useState(false);
	const [value, setValue] = useState("");
	const [fieldError, setFieldError] = useState("");
	const [saving, setSaving] = useState(false);
	const [status, setStatus] = useState("");
	const base = `/api/parties/${encodeURIComponent(partyId)}/venue-prices`;

	useEffect(() => {
		let cancelled = false;
		api<{ reports: PartyPriceReportDto[] }>(base)
			.then((data) => {
				if (!cancelled) setState({ status: "ready", report: data.reports.find((report) => report.venueKey === venueKey) ?? null });
			})
			.catch((caught) => {
				if (!cancelled) setState({ status: "error", message: errorMessage(caught, "Could not load your price report.") });
			});
		return () => { cancelled = true; };
	}, [api, base, venueKey]);

	if (state.status === "loading") return null;
	if (state.status === "error") return <p className="venue-details-note" role="alert">{state.message}</p>;
	const report = state.report;

	const save = async (event: FormEvent) => {
		event.preventDefault();
		const parsed = parsePoundsToPence(value);
		if ("error" in parsed) {
			setFieldError(parsed.error);
			return;
		}
		setFieldError("");
		setSaving(true);
		setStatus("");
		try {
			const data = await api<{ report: PartyPriceReportDto }>(base, { method: "PUT", json: { venueKey, pricePerHeadPence: parsed.pence } });
			setState({ status: "ready", report: data.report });
			setEditing(false);
			setStatus("Saved. Thank you!");
		} catch (caught) {
			setFieldError(errorMessage(caught, "Could not save your price."));
		} finally {
			setSaving(false);
		}
	};

	const remove = async () => {
		setSaving(true);
		setStatus("");
		try {
			await api(`${base}?${new URLSearchParams({ venueKey })}`, { method: "DELETE" });
			setState({ status: "ready", report: null });
			setStatus("Removed.");
		} catch (caught) {
			setStatus(errorMessage(caught, "Could not remove your price."));
		} finally {
			setSaving(false);
		}
	};

	return (
		<div className="venue-details-report">
			{report && !editing ? (
				<div className="venue-details-report-summary">
					<p>Your party paid about <strong>{formatPounds(report.pricePerHeadPence)}</strong> per head.</p>
					<div className="cluster">
						<button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={() => {
							setValue(penceToPoundsInput(report.pricePerHeadPence));
							setEditing(true);
							setStatus("");
						}}>Edit</button>
						<button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => void remove()}>Remove</button>
					</div>
				</div>
			) : (
				<form className="venue-details-report-form" onSubmit={(event) => void save(event)} noValidate>
					<div className="field">
						<label htmlFor={inputId}>What did you pay per head?</label>
						<div className="venue-details-report-row">
							<div className="input-affix venue-details-report-input">
								<span aria-hidden="true">£</span>
								<input
									id={inputId}
									className="input"
									inputMode="decimal"
									autoComplete="off"
									value={value}
									onChange={(event) => setValue(event.target.value)}
									aria-invalid={fieldError ? true : undefined}
									aria-describedby={errorId}
									placeholder="35"
								/>
							</div>
							<button type="submit" className="btn btn-primary btn-sm" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
							{editing && (
								<button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => { setEditing(false); setFieldError(""); }}>Cancel</button>
							)}
						</div>
						<p className="field-error" id={errorId} role="alert">{fieldError}</p>
					</div>
				</form>
			)}
			<p className="venue-details-note">Shared anonymously: your party and name are never shown. Prices appear to others, marked unverified, once three organisers have reported.</p>
			<p className="venue-details-note" role="status">{status}</p>
		</div>
	);
}
