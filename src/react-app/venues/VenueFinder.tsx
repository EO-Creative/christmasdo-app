import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseSearchIntent, type SearchIntent, type VenueType } from "../../shared/search-intent.ts";
import { ANCHOR_DEFAULT_RADIUS_KM, formatRadius, isRadiusKm, type RadiusKm, type SearchAnchor } from "../../shared/venue-search.ts";
import { LocationCombobox } from "../components/LocationCombobox";
import { Link } from "../components/Link";
import type { GeocodingResult, LocationSearchResponse } from "../lib/location";
import { getBrowserId } from "../lib/storage";
import { IntentPanel } from "./IntentPanel";
import { AnchorBanner, AnchorPill, BackToTownButton, NearbyButton, PlanAnchorPicker } from "./NearbySearch";
import { anchorContext, formatDistance, shouldSearchMapArea, typesAround, type AnchorOption } from "./nearby-utils";
import { ResultsMap } from "./ResultsMap";
import { ClaimVenueLink, VenueProfileDetails, profileListedCapacity } from "./VenueProfileBits";
import { VenueMoreDetails } from "./VenueMoreDetails";
import { distanceMeters, getVenueCoordinates, type VenueType as MapVenueType } from "./map-utils";
import { getCapacityStatus } from "./venue-utils";
import { mapSearchCenter, normalizedResults, radiusOptions, requestJson, safeWebsiteUrl, venueTypeLabels, venueTypes } from "./venue-helpers";
import type { SearchSnapshot, SharedSearchResponse, ShortlistItem, Venue, VenueSearchResponse } from "./types";
import "./venues.css";

export interface VenueFinderProps {
	/** Embedded in a party: searches are saved with this partyId and become the party's shared shortlist. */
	partyId?: string;
	/** Shared search to open on mount (the party's active search). Ignored when standalone. */
	initialSearchId?: string;
	/** Pre-fills the location (with coordinates, no geocoding is needed). */
	defaultLocation?: { label: string; lat: number | null; lon: number | null } | null;
	/** Pre-fills the group size. */
	defaultGroupSize?: number;
	/** Called after a party search is saved (the party's active search changed). */
	onSearchSaved?: (searchId: string) => void;
	/** Extra places to search near (e.g. the party's itinerary stops with coordinates). */
	anchorOptions?: AnchorOption[];
}

/** What "Back to <town> search" returns to after searching near a venue. */
interface TownReturn {
	/** The town search's location label, fixed when the anchor search starts. */
	label: string;
	types: VenueType[];
	radiusKm: RadiusKm;
	/** Standalone only: the town search's share id, reopened as it was (shortlist and votes included). */
	shareId?: string;
}

/** Overrides for one search run; anything omitted comes from the form. `anchor: null` searches the town. */
interface SearchRequest {
	anchor?: SearchAnchor | null;
	/** Anchor searches: the town search to return to (defaults to the current one). */
	town?: TownReturn;
	types?: VenueType[];
	radiusKm?: number;
	/** Called once the search goes ahead (after any confirmation). */
	onStart?: () => void;
}

/**
 * The venue finder: describe the night → AI-assisted filters → Geoapify search by category →
 * list/map → shared shortlist with one vote per category per browser.
 *
 * Standalone (`/venues`, legacy `/?share=<id>`): share links use `?share=<id>`.
 * Embedded (`partyId` set): no URL changes; everyone in the party sees the party's active shortlist.
 */
export function VenueFinder({ partyId, initialSearchId, defaultLocation, defaultGroupSize, onSearchSaved, anchorOptions = [] }: VenueFinderProps) {
	const embedded = Boolean(partyId);
	const [initialShareId] = useState(() => partyId
		? initialSearchId ?? ""
		: new URLSearchParams(window.location.search).get("share") || "");
	const [prompt, setPrompt] = useState("");
	const [searchedPrompt, setSearchedPrompt] = useState("");
	const [location, setLocation] = useState(defaultLocation?.label ?? "");
	const [selectedLocation, setSelectedLocation] = useState<GeocodingResult | undefined>(() =>
		defaultLocation && defaultLocation.lat !== null && defaultLocation.lon !== null
			? { id: defaultLocation.label, label: defaultLocation.label, lat: defaultLocation.lat, lon: defaultLocation.lon }
			: undefined);
	const [groupSize, setGroupSize] = useState(String(defaultGroupSize ?? 10));
	const [groupSizeEdited, setGroupSizeEdited] = useState(false);
	const [appliedDefaultGroupSize, setAppliedDefaultGroupSize] = useState(defaultGroupSize);
	const [searchedGroupSize, setSearchedGroupSize] = useState(10);
	const [searchedLocation, setSearchedLocation] = useState("");
	const [searchedHasTown, setSearchedHasTown] = useState(false);
	const [searchedCoordinates, setSearchedCoordinates] = useState<{ lat: number; lon: number }>();
	const [searchedRadiusKm, setSearchedRadiusKm] = useState(5);
	const [searchedTypes, setSearchedTypes] = useState<VenueType[]>([]);
	const [types, setTypes] = useState({ activities: false, food: false, drinks: false });
	const [radiusKm, setRadiusKm] = useState(5);
	const [results, setResults] = useState<Record<VenueType, Venue[]>>({ activities: [], food: [], drinks: [] });
	const [sharedResults, setSharedResults] = useState<Record<VenueType, Venue[]>>({ activities: [], food: [], drinks: [] });
	// locationKey: where example venues were looked up; edited: the person changed the chips (do not re-interpret).
	const [interpreted, setInterpreted] = useState<{ prompt: string; intent: SearchIntent; source: "ai" | "rules" | "saved"; locationKey?: string; edited?: boolean }>();
	const [searchedIntent, setSearchedIntent] = useState<SearchIntent>(() => parseSearchIntent(""));
	const [interpreting, setInterpreting] = useState(false);
	const [typesEdited, setTypesEdited] = useState(false);
	const promptRef = useRef(prompt);
	const [mapCenter, setMapCenter] = useState<{ lat: number; lon: number }>();
	// The visible map centre the current results were searched from (exact, not snapped).
	const lastMapCenter = useRef<{ lat: number; lon: number }>(undefined);
	const [mapLoading, setMapLoading] = useState(false);
	const [mapError, setMapError] = useState("");
	const [mapRetry, setMapRetry] = useState(0);
	const [distanceFromId, setDistanceFromId] = useState("");
	const [distanceToId, setDistanceToId] = useState("");
	const [shareId, setShareId] = useState(initialShareId);
	const [voterId, setVoterId] = useState("");
	const [shortlist, setShortlist] = useState<ShortlistItem[]>([]);
	const [refreshingShare, setRefreshingShare] = useState(false);
	const [busyVenueId, setBusyVenueId] = useState("");
	const [copied, setCopied] = useState(false);
	const [loading, setLoading] = useState(false);
	const [hasSearched, setHasSearched] = useState(false);
	const [resultsView, setResultsView] = useState<"list" | "map">("list");
	const [error, setError] = useState("");
	const [shareError, setShareError] = useState("");
	// "Search near a venue": `anchor` is the centre the form will search (cleared by choosing another
	// location or moving the map), `searchedAnchor` the centre of the results shown.
	const [anchor, setAnchor] = useState<SearchAnchor>();
	const [searchedAnchor, setSearchedAnchor] = useState<SearchAnchor>();
	const [townReturn, setTownReturn] = useState<TownReturn>();
	const resultsRef = useRef<HTMLElement>(null);
	// A later default (e.g. the party's confirmed headcount arriving) replaces the group size only while
	// it is untouched and no search or shared shortlist has been loaded.
	if (defaultGroupSize !== appliedDefaultGroupSize) {
		setAppliedDefaultGroupSize(defaultGroupSize);
		if (defaultGroupSize !== undefined && !groupSizeEdited && !hasSearched && !shareId) setGroupSize(String(defaultGroupSize));
	}
	const promptIntent = interpreted?.prompt === prompt.trim() ? interpreted.intent : parseSearchIntent(prompt);
	const interpretationStatus = interpreted?.prompt !== prompt.trim()
		? "Preliminary phrase suggestions. Interpret the description or search to use AI."
		: interpreted.edited ? "Your edited filters; they are used as shown."
			: interpreted.source === "ai" ? "AI interpretation; review the suggested filters."
				: interpreted.source === "saved" ? "Showing the filters saved with this shared search."
					: "AI unavailable or not used; using phrase matching. Review the filters.";
	const editIntent = (intent: SearchIntent) => {
		const text = prompt.trim();
		const previous = interpreted?.prompt === text ? interpreted : undefined;
		setInterpreted({ prompt: text, intent, source: previous?.source ?? "rules", locationKey: previous?.locationKey, edited: true });
		// A newly added category's venue type is searched too.
		const added = intent.types.filter((type) => !promptIntent.types.includes(type));
		if (added.length) setTypes((current) => ({ ...current, ...Object.fromEntries(added.map((type) => [type, true])) }));
	};

	const applySharedSearch = useCallback((shared: SharedSearchResponse) => {
		const snapshot = shared.snapshot;
		setShareId(shared.id);
		setPrompt(snapshot.prompt ?? "");
		promptRef.current = snapshot.prompt ?? "";
		setSearchedPrompt(snapshot.prompt ?? "");
		setSearchedIntent(snapshot.intent ?? parseSearchIntent(snapshot.prompt ?? ""));
		setInterpreted(snapshot.intent ? { prompt: snapshot.prompt ?? "", intent: snapshot.intent, source: "saved" } : undefined);
		setTypesEdited(true);
		setMapCenter(undefined);
		const townSearch = snapshot.anchor?.from;
		const shownAnchor: SearchAnchor | undefined = snapshot.anchor && {
			name: snapshot.anchor.name,
			...(snapshot.anchor.venueId ? { venueId: snapshot.anchor.venueId } : {}),
			lat: snapshot.anchor.lat,
			lon: snapshot.anchor.lon,
		};
		setAnchor(shownAnchor);
		setSearchedAnchor(shownAnchor);
		// The way back: the snapshot's town (unless the anchor stood in as the location), repeated with the
		// town search's saved types and radius (older anchored snapshots: every type at 5 km).
		setTownReturn(shownAnchor && snapshot.location.label !== shownAnchor.name ? {
			label: snapshot.location.label,
			types: townSearch?.types ?? [...venueTypes],
			radiusKm: townSearch?.radiusKm ?? 5,
		} : undefined);
		const searchCentre = shownAnchor ?? snapshot.location;
		lastMapCenter.current = { lat: searchCentre.lat, lon: searchCentre.lon };
		setSearchedHasTown(!shownAnchor || snapshot.location.label !== shownAnchor.name);
		setLocation(snapshot.location.label);
		setSelectedLocation({
			id: snapshot.location.label,
			label: snapshot.location.label,
			lat: snapshot.location.lat,
			lon: snapshot.location.lon,
		});
		setGroupSize(String(snapshot.groupSize));
		setSearchedGroupSize(snapshot.groupSize);
		setSearchedLocation(snapshot.location.label);
		setSearchedCoordinates({ lat: searchCentre.lat, lon: searchCentre.lon });
		setSearchedRadiusKm(snapshot.radiusKm);
		setSearchedTypes(snapshot.types);
		setRadiusKm(snapshot.radiusKm);
		setTypes({
			activities: snapshot.types.includes("activities"),
			food: snapshot.types.includes("food"),
			drinks: snapshot.types.includes("drinks"),
		});
		setResults(snapshot.results);
		setSharedResults(snapshot.results);
		setShortlist(shared.shortlist);
		setHasSearched(true);
	}, []);

	const loadSharedSearch = useCallback(async (id: string, browserVoterId: string, applySnapshot = true) => {
		const shared = await requestJson<SharedSearchResponse>(
			`/api/searches/${encodeURIComponent(id)}?voterId=${encodeURIComponent(browserVoterId)}`,
		);
		if (applySnapshot) applySharedSearch(shared);
		else {
			setShortlist(shared.shortlist);
			setSharedResults(shared.snapshot.results);
		}
	}, [applySharedSearch]);

	useEffect(() => {
		const browserVoterId = getBrowserId();
		setVoterId(browserVoterId);
		const sharedId = initialShareId;
		if (!sharedId) return;

		setLoading(true);
		loadSharedSearch(sharedId, browserVoterId).catch((caughtError) => {
			setError(caughtError instanceof Error ? caughtError.message : "Could not open this shared search.");
		}).finally(() => setLoading(false));
	}, [loadSharedSearch, initialShareId]);

	useEffect(() => {
		if (!shareId || !voterId) return;
		let active = true;
		const refresh = async () => {
			try {
				const shared = await requestJson<SharedSearchResponse>(
					`/api/searches/${encodeURIComponent(shareId)}?voterId=${encodeURIComponent(voterId)}`,
				);
				if (active) {
					setShortlist(shared.shortlist);
					setSharedResults(shared.snapshot.results);
				}
			} catch {
				if (active) setShareError("Could not refresh shared votes; try again shortly.");
			}
		};
		const timer = window.setInterval(refresh, 30000);
		return () => {
			active = false;
			window.clearInterval(timer);
		};
	}, [shareId, voterId]);

	const handleTypeChange = (type: keyof typeof types) => {
		setTypesEdited(true);
		setTypes((prev) => ({ ...prev, [type]: !prev[type] }));
	};

	const handlePromptChange = (value: string) => {
		setPrompt(value);
		promptRef.current = value;
		setInterpreted(undefined);
		setTypesEdited(false);
		const inferredTypes = parseSearchIntent(value).types;
		setTypes({
			activities: inferredTypes.includes("activities"),
			food: inferredTypes.includes("food"),
			drinks: inferredTypes.includes("drinks"),
		});
	};

	const interpretDescription = async (text: string, place?: { lat: number; lon: number; label?: string }, force = false) => {
		if (!text) return { intent: parseSearchIntent(""), source: "rules" as const };
		const locationKey = place ? `${place.lat},${place.lon}` : undefined;
		// Edited chips and a shared search's saved filters are used as they are. Otherwise example venues
		// ("like Flight Club") are looked up near the location, so a new location re-interprets them.
		if (!force && interpreted?.prompt === text && (interpreted.edited || interpreted.source === "saved" ||
			!interpreted.intent.referenceVenues?.length || !locationKey || interpreted.locationKey === locationKey)) return interpreted;
		setInterpreting(true);
		try {
			const data = await requestJson<{ intent: SearchIntent; source: "ai" | "rules" }>("/api/interpret", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(place
					? { prompt: text, location: { lat: place.lat, lon: place.lon, ...(place.label ? { label: place.label.slice(0, 200) } : {}) } }
					: { prompt: text }),
			}).catch(() => ({ intent: parseSearchIntent(text), source: "rules" as const }));
			if (promptRef.current.trim() !== text) throw new Error("Your description changed; please search again.");
			setInterpreted({ prompt: text, ...data, locationKey });
			return data;
		} finally {
			setInterpreting(false);
		}
	};

	const interpretForReview = async () => {
		setError("");
		const text = prompt.trim();
		const keptFilters = interpreted?.prompt === text && (interpreted.edited || interpreted.source === "saved");
		// Asking again replaces edited or saved filters with a fresh interpretation.
		if (keptFilters && !window.confirm("Interpret the description again? This replaces the filters shown below.")) return;
		try {
			const data = await interpretDescription(text, selectedLocation, true);
			setTypes(Object.fromEntries(venueTypes.map((type) => [type, data.intent.types.includes(type)])) as typeof types);
			setTypesEdited(false);
		} catch (caughtError) {
			setError(caughtError instanceof Error ? caughtError.message : "Could not interpret your description.");
		}
	};

	/** Runs a search and saves it for sharing. Resolves false if the user cancelled it. */
	const runSearch = async (request: SearchRequest = {}): Promise<boolean> => {
		const searchAnchor = request.anchor === undefined ? anchor : request.anchor ?? undefined;
		const searchRadiusKm = request.radiusKm ?? radiusKm;
		if (embedded && shareId && shortlist.length > 0 && !window.confirm(searchAnchor
			? `Searching near ${searchAnchor.name} replaces the party’s shared shortlist and its votes for everyone. Continue?`
			: "A new search replaces the party’s shared shortlist and its votes for everyone. Continue?")) return false;
		request.onStart?.();
		// A town search forgets any earlier way back; an anchor search keeps (or is given) its town.
		const town = searchAnchor ? request.town ?? townReturn : undefined;
		setTownReturn(town);
		setAnchor(searchAnchor);
		setSearchedAnchor(undefined);
		setRadiusKm(searchRadiusKm);
		if (request.types) {
			setTypesEdited(true);
			setTypes(Object.fromEntries(venueTypes.map((type) => [type, request.types!.includes(type)])) as typeof types);
		}
		setError("");
		setShareError("");
		setShareId("");
		setShortlist([]);
		setResults({ activities: [], food: [], drinks: [] });
		setSearchedCoordinates(undefined);
		setHasSearched(true);
		// Standalone: drop the old share id. Legacy "/?share=" pages move to /venues so the router keeps this view.
		if (!embedded) window.history.replaceState(null, "", window.location.pathname === "/" ? "/venues" : window.location.pathname);
		const submittedPrompt = prompt.trim();

		const requestedGroupSize = Number(groupSize);
		if (!Number.isSafeInteger(requestedGroupSize) || requestedGroupSize < 1 || requestedGroupSize > 10000) {
			setError("Enter a whole number of people between 1 and 10,000.");
			return true;
		}

		setSearchedGroupSize(requestedGroupSize);
		setLoading(true);
		try {
			let place = selectedLocation;
			// Near a venue the anchor is the centre; without a town it also stands in as the location.
			if (!place && searchAnchor) place = { id: searchAnchor.name, label: searchAnchor.name, lat: searchAnchor.lat, lon: searchAnchor.lon };
			if (!place) {
				const geocodingResults = await requestJson<LocationSearchResponse>(
					`/api/geocode?q=${encodeURIComponent(location.trim())}`,
				);
				place = geocodingResults.results?.[0];
			}
			if (!place) throw new Error("We couldn't find that location. Try a nearby town or city.");

			const lat = Number(place.lat);
			const lon = Number(place.lon);
			if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
				throw new Error("The location search returned invalid coordinates. Please try another place.");
			}
			const centre = searchAnchor ?? { lat, lon };
			// Example venues ("like Flight Club") are looked up around the search centre.
			const interpretation = await interpretDescription(submittedPrompt, { lat: centre.lat, lon: centre.lon, label: place.label });
			const selectedTypes = request.types ?? (typesEdited || !submittedPrompt
				? venueTypes.filter((type) => types[type]) : interpretation.intent.types);
			if (selectedTypes.length === 0) throw new Error("Choose at least one venue type to search.");
			setTypes(Object.fromEntries(venueTypes.map((type) => [type, selectedTypes.includes(type)])) as typeof types);
			const params = new URLSearchParams({
				lat: String(centre.lat),
				lon: String(centre.lon),
				types: selectedTypes.join(","),
				groupSize: String(requestedGroupSize),
				radiusKm: String(searchRadiusKm),
				prompt: submittedPrompt,
				intent: JSON.stringify(interpretation.intent),
			});
			const venueData = await requestJson<VenueSearchResponse>(`/api/venues?${params}`);
			const groupedResults = normalizedResults(venueData, requestedGroupSize);
			setResults(groupedResults);
			setSharedResults(groupedResults);
			setMapCenter(undefined);
			lastMapCenter.current = { lat: centre.lat, lon: centre.lon };
			// False when the anchor stood in as the location (no town was chosen).
			setSearchedHasTown(!searchAnchor || Boolean(selectedLocation));
			if (!searchAnchor || selectedLocation) {
				setLocation(place.label);
				setSelectedLocation(place);
			}
			setSearchedCoordinates({ lat: centre.lat, lon: centre.lon });
			setSearchedAnchor(searchAnchor);
			const snapshot: SearchSnapshot = {
				location: { label: place.label, lat, lon },
				groupSize: requestedGroupSize,
				radiusKm: searchRadiusKm,
				types: selectedTypes,
				prompt: submittedPrompt || undefined,
				intent: interpretation.intent,
				...(searchAnchor ? { anchor: { ...searchAnchor, ...(town ? { from: { types: town.types, radiusKm: town.radiusKm } } : {}) } } : {}),
				results: groupedResults,
			};
			setSearchedPrompt(submittedPrompt);
			setSearchedIntent(interpretation.intent);
			setSearchedLocation(snapshot.location.label);
			setSearchedRadiusKm(snapshot.radiusKm);
			setSearchedTypes(snapshot.types);
			try {
				const saved = await requestJson<{ id: string }>("/api/searches", {
					method: "POST",
					headers: { "Content-Type": "application/json", ...(partyId ? { "X-Browser-Id": getBrowserId() } : {}) },
					body: JSON.stringify(partyId ? { ...snapshot, partyId } : snapshot),
				});
				setShareId(saved.id);
				setShortlist([]);
				if (partyId) {
					onSearchSaved?.(saved.id);
				} else {
					const url = new URL(window.location.href);
					url.searchParams.set("share", saved.id);
					window.history.replaceState(null, "", url);
				}
			} catch (caughtError) {
				setShareError(caughtError instanceof Error ? caughtError.message : "Search results could not be saved for sharing.");
			}
		} catch (caughtError) {
			setError(caughtError instanceof Error ? caughtError.message : "Search failed. Please try again.");
		} finally {
			setLoading(false);
		}
		return true;
	};

	const searchVenues = (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		void runSearch();
	};

	/** "Find nearby…": re-centre on a venue or plan stop, 1 km by default, searching the other venue types. */
	const searchNear = async (target: SearchAnchor, ownType?: VenueType) => {
		const currentTypes = searchedTypes.length ? searchedTypes : venueTypes.filter((type) => types[type]);
		// Already near a venue: keep the original way back. Otherwise the town shown now becomes it — the
		// searched town, or (before any search) the town in the form.
		const formTown = selectedLocation?.label ?? location.trim();
		const returnTo: TownReturn | undefined = townReturn ?? (searchedAnchor || anchor ? undefined
			: hasSearched && searchedLocation && searchedHasTown ? {
				label: searchedLocation,
				types: currentTypes.length ? currentTypes : [...venueTypes],
				radiusKm: isRadiusKm(searchedRadiusKm) ? searchedRadiusKm : 5,
				shareId: !embedded && shareId ? shareId : undefined,
			}
			: !hasSearched && formTown ? {
				label: formTown,
				types: currentTypes.length ? currentTypes : [...venueTypes],
				radiusKm: isRadiusKm(radiusKm) ? radiusKm : 5,
			} : undefined);
		// The clicked card is replaced by the new results, so move focus (and the view) to the results.
		await runSearch({
			anchor: target, town: returnTo, types: typesAround(ownType, currentTypes), radiusKm: ANCHOR_DEFAULT_RADIUS_KM,
			onStart: () => resultsRef.current?.focus(),
		});
	};

	// The town to return to, fixed when the anchor search started; none when the anchor was the only location.
	const backLabel = townReturn?.label;

	/** "Back to <town> search": reopen the town search (standalone) or run it again. */
	const backToTown = async () => {
		const returnTo = townReturn;
		if (!returnTo) {
			// The anchor was the only location: let the user type a town instead.
			setAnchor(undefined);
			setLocation("");
			setSelectedLocation(undefined);
			setTownReturn(undefined);
			document.getElementById("location")?.focus();
			return;
		}
		if (!embedded && returnTo?.shareId) {
			setError("");
			setShareError("");
			setLoading(true);
			try {
				await loadSharedSearch(returnTo.shareId, voterId || getBrowserId());
				const url = new URL(window.location.href);
				url.searchParams.set("share", returnTo.shareId);
				window.history.replaceState(null, "", url);
			} catch (caughtError) {
				setError(caughtError instanceof Error ? caughtError.message : "Could not reopen the town search.");
			} finally {
				setLoading(false);
			}
			return;
		}
		await runSearch({ anchor: null, types: returnTo.types, radiusKm: returnTo.radiusKm });
	};

	useEffect(() => {
		if (!mapCenter || resultsView !== "map" || !searchedTypes.length) return;
		const controller = new AbortController();
		const timer = window.setTimeout(async () => {
			setMapLoading(true);
			setMapError("");
			try {
				const params = new URLSearchParams({
					lat: String(mapCenter.lat), lon: String(mapCenter.lon), types: searchedTypes.join(","),
					groupSize: String(searchedGroupSize), radiusKm: String(searchedRadiusKm),
					intent: JSON.stringify(searchedIntent),
				});
				const data = await requestJson<VenueSearchResponse>(`/api/venues?${params}`, { signal: controller.signal });
				if (!controller.signal.aborted) setResults(normalizedResults(data, searchedGroupSize));
			} catch {
				if (!controller.signal.aborted) setMapError("Could not refresh venues for this area. Move the map or try again.");
			} finally {
				if (!controller.signal.aborted) setMapLoading(false);
			}
		}, 700);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [mapCenter, mapRetry, resultsView, searchedTypes, searchedGroupSize, searchedRadiusKm, searchedIntent]);

	const selectedLabels = searchedTypes.map((type) => venueTypeLabels[type]);
	const allResults = venueTypes.flatMap((type) => results[type]);
	const mapVenues = useMemo(() => searchedTypes.flatMap((type) =>
		results[type].map((venue) => ({ venue, type: type as MapVenueType })),
	), [results, searchedTypes]);
	const shortlistedVenues = shortlist.map((item) => ({
		item,
		venue: venueTypes.flatMap((type) => sharedResults[type]).find((candidate) => candidate.id === item.venueId),
	})).filter((entry): entry is { item: ShortlistItem; venue: Venue } => Boolean(entry.venue));
	const shortlistedVenuesByType = (type: VenueType) => shortlist.flatMap((item) => {
		const venue = sharedResults[type].find((candidate) => candidate.id === item.venueId);
		return venue ? [{ item, venue }] : [];
	}).sort((first, second) => second.item.votes[type] - first.item.votes[type] || first.item.addedAt - second.item.addedAt);
	const distanceVenues = shortlistedVenues.flatMap(({ venue }) => {
		const lat = venue.lat ?? venue.center?.lat;
		const lon = venue.lon ?? venue.center?.lon;
		return typeof lat === "number" && typeof lon === "number" ? [{ venue, lat, lon }] : [];
	});
	const distanceFrom = distanceVenues.find(({ venue }) => venue.id === distanceFromId) ?? distanceVenues[0];
	const distanceTo = distanceVenues.find(({ venue }) => venue.id === distanceToId) ?? distanceVenues.find(({ venue }) => venue.id !== distanceFrom?.venue.id);
	const shortlistDistance = distanceFrom && distanceTo ? distanceMeters(distanceFrom, distanceTo) : undefined;

	const handleViewportChange = (center: { lat: number; lon: number }) => {
		// Only search again once the view has moved a real share of the radius (small nudges keep the
		// results and any anchor), then search from a grid cell centre so nearby searches share the cache.
		if (!shouldSearchMapArea(lastMapCenter.current, center, searchedRadiusKm)) return;
		lastMapCenter.current = center;
		const rounded = mapSearchCenter(center, searchedRadiusKm);
		// "Search this area" replaces the anchor: results are now around the map centre.
		setAnchor(undefined);
		setSearchedAnchor(undefined);
		setMapCenter(rounded);
	};
	const shareUrl = shareId ? new URL(`?share=${encodeURIComponent(shareId)}`, window.location.href).href : "";

	const refreshVotes = async () => {
		if (!shareId || !voterId) return;
		setRefreshingShare(true);
		setShareError("");
		try {
			await loadSharedSearch(shareId, voterId, false);
		} catch (caughtError) {
			setShareError(caughtError instanceof Error ? caughtError.message : "Could not refresh the shared shortlist.");
		} finally {
			setRefreshingShare(false);
		}
	};

	const updateShortlist = async (venueId: string, action: "add" | "remove") => {
		if (!shareId) return;
		setBusyVenueId(venueId);
		setShareError("");
		try {
			const entries = searchedTypes.flatMap((type) => {
				const venue = results[type].find((candidate) => candidate.id === venueId);
				return venue ? [{ type, venue }] : [];
			});
			await requestJson(`/api/searches/${encodeURIComponent(shareId)}/shortlist`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ venueId, action, ...(action === "add" && entries.length ? { entries } : {}) }),
			});
			await loadSharedSearch(shareId, voterId, false);
		} catch (caughtError) {
			setShareError(caughtError instanceof Error ? caughtError.message : "Could not update the shared shortlist.");
		} finally {
			setBusyVenueId("");
		}
	};

	const toggleVote = async (venueId: string, category: VenueType, voted: boolean) => {
		if (!shareId || !voterId) return;
		setBusyVenueId(venueId);
		setShareError("");
		try {
			if (!sharedResults[category].some((venue) => venue.id === venueId)) {
				const venue = results[category].find((candidate) => candidate.id === venueId);
				if (!venue) throw new Error("This venue is no longer available in this category.");
				await requestJson(`/api/searches/${encodeURIComponent(shareId)}/shortlist`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ venueId, action: "add", entries: [{ type: category, venue }] }),
				});
			}
			await requestJson(`/api/searches/${encodeURIComponent(shareId)}/votes`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ venueId, category, voterId, voted: !voted }),
			});
			await loadSharedSearch(shareId, voterId, false);
		} catch (caughtError) {
			setShareError(caughtError instanceof Error ? caughtError.message : "Could not record your vote.");
		} finally {
			setBusyVenueId("");
		}
	};

	const copyShareLink = async () => {
		try {
			await navigator.clipboard.writeText(shareUrl);
			setCopied(true);
			window.setTimeout(() => setCopied(false), 1800);
		} catch {
			setShareError("Could not copy the link. Select and copy the share URL instead.");
		}
	};

	const renderVenueCard = (venue: Venue, categoryType: VenueType, shortlistItem?: ShortlistItem) => {
		const lat = venue.lat ?? venue.center?.lat;
		const lon = venue.lon ?? venue.center?.lon;
		// A verified venue's own stated capacity wins over map data.
		const listedCapacity = profileListedCapacity(venue) ?? venue.tags.capacity;
		const capacityStatus = getCapacityStatus(listedCapacity, searchedGroupSize);
		const category = (venue.category || venue.tags.amenity || venue.tags.leisure || "venue")
			.replace(/_/g, " ")
			.replace(/^\w/, (letter) => letter.toUpperCase());
		const address = venue.address || [
			[venue.tags["addr:housenumber"], venue.tags["addr:street"]].filter(Boolean).join(" "),
			venue.tags["addr:city"],
			venue.tags["addr:postcode"],
		].filter(Boolean).join(", ");
		const coordinates = getVenueCoordinates(venue);
		const isAnchor = Boolean(searchedAnchor?.venueId && searchedAnchor.venueId === venue.id);
		const anchorDistance = searchedAnchor && coordinates ? distanceMeters(searchedAnchor, coordinates) : undefined;
		const distance = anchorDistance !== undefined && searchedAnchor
			? (isAnchor ? "" : `${formatDistance(anchorDistance)} from ${searchedAnchor.name}`)
			: typeof venue.distance === "number" ? `${(venue.distance / 1000).toFixed(1)} km from its search centre` : "";
		const website = venue.tags.website ? safeWebsiteUrl(venue.tags.website) : undefined;
		const phoneLink = venue.tags.phone?.replace(/[^\d+]/g, "");
		const mapUrl = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
		const isShortlisted = Boolean(shortlistItem);
		const votedByMe = shortlistItem?.votedByMe.includes(categoryType) ?? false;
		const alreadyVotedInCategory = shortlist.some((item) => item.votedByMe.includes(categoryType));

		return (
			<article className="venue-card" key={`${categoryType}-${venue.id}`}>
				<div className="venue-card-topline">
					<span className="category-pill">{category}</span>
					{isAnchor && <AnchorPill />}
					<span className={`capacity-status ${capacityStatus}`}>
						{capacityStatus === "fits" ? "Capacity listed" : capacityStatus === "too-small" ? "May be too small" : "Capacity unknown"}
					</span>
				</div>
				<h3>{venue.tags.name}</h3>
				{address && <p className="venue-address">{address}</p>}
				{distance && <p className="venue-distance">{distance}</p>}
				<VenueProfileDetails venue={venue} />
				<p className={`capacity-detail ${capacityStatus}`}>
					{capacityStatus === "fits" && `Listed capacity: ${listedCapacity} people`}
					{capacityStatus === "too-small" && `Listed for ${listedCapacity} people; your group is ${searchedGroupSize}`}
					{capacityStatus === "unknown" && (listedCapacity ? `Capacity listed: ${listedCapacity} (confirm with venue).` : "Capacity unknown; ask the venue about your group.")}
				</p>
				{(venue.tags.price || !venue.pricePerHead) && <p className="capacity-detail">{venue.tags.price ?`Listed price information: ${venue.tags.price}. Confirm current group prices.` : "Price unknown; ask the venue for a quote."}</p>}
				<div className="venue-links">
					<a href={mapUrl} target="_blank" rel="noreferrer">View map <span aria-hidden="true">↗</span></a>
					{website && <a href={website} target="_blank" rel="noreferrer">Website <span aria-hidden="true">↗</span></a>}
					{phoneLink && <a href={`tel:${phoneLink}`}>Call venue</a>}
					{!isAnchor && <NearbyButton venue={venue} disabled={loading} onFind={(target) => void searchNear(target, categoryType)} />}
				</div>
				<VenueMoreDetails venue={venue} />
				<ClaimVenueLink venue={venue} />
				{shareId && (
					<div className="venue-actions">
						<button
							type="button"
							className="shortlist-button"
							disabled={busyVenueId === venue.id}
							onClick={() => updateShortlist(venue.id, isShortlisted ? "remove" : "add")}
						>
							{busyVenueId === venue.id ? "Saving…" : isShortlisted ? "Remove from shortlist" : "Add to shortlist"}
						</button>
						{shortlistItem && (
							<button
								type="button"
								className={votedByMe ? "vote-button voted" : "vote-button"}
								disabled={busyVenueId === venue.id}
								onClick={() => toggleVote(venue.id, categoryType, votedByMe)}
							>
								{votedByMe ? "Your vote · " : alreadyVotedInCategory ? "Change vote · " : "Vote · "}{shortlistItem.votes[categoryType]}
							</button>
						)}
					</div>
				)}
			</article>
		);
	};

	return (
		<div className={embedded ? "venue-finder venue-finder-embedded" : "page venue-finder"}>
			{shareId && (
				<section className="shortlist-section shared-shortlist" aria-labelledby="shortlist-heading">
					<div className="category-heading">
						<div>
							<p className="step-label">Group decision</p>
							<h2 id="shortlist-heading">Shortlist and votes</h2>
						</div>
						<span>{shortlistedVenues.length} selected</span>
					</div>
					{searchedLocation && <p className="results-context">{searchedAnchor
						? `${anchorContext(searchedAnchor, searchedRadiusKm)} · ${searchedGroupSize} people`
						: `${searchedLocation} · ${searchedGroupSize} people · ${formatRadius(searchedRadiusKm)} radius`}</p>}
					<div className="share-panel">
						<div>
							<h3>{embedded ? "Decide together" : "Share and decide together"}</h3>
							<p>{embedded
								? "Everyone in this party sees this shortlist and can add venues and vote. Each person can choose one venue per category."
								: "Anyone with this link can add venues to the shortlist and vote. Each browser can choose one venue per category."}</p>
						</div>
						<div className={embedded ? "share-link-row share-link-row-embedded" : "share-link-row"}>
							{!embedded && <input aria-label="Shareable search link" readOnly value={shareUrl} onFocus={(event) => event.currentTarget.select()} />}
							{!embedded && <button type="button" className="share-button" onClick={copyShareLink}>{copied ? "Copied" : "Copy link"}</button>}
							<button type="button" className="refresh-button" onClick={refreshVotes} disabled={refreshingShare || !voterId}>
								{refreshingShare ? "Refreshing…" : "Refresh votes"}
							</button>
						</div>
						<p className="share-note">A normal refresh keeps this browser’s local voting ID. It is not identity-verified; clearing browser storage or switching browsers can create another vote identity.</p>
					</div>
					{error && <p className="alert alert-error share-error" role="alert">{error}</p>}
					{shareError && <p className="alert alert-error share-error" role="alert">{shareError}</p>}
					{distanceVenues.length >= 2 && (
						<div className="shortlist-distance">
							<h3>Distance between venues</h3>
							<label>From <select value={distanceFrom?.venue.id ?? ""} onChange={(event) => setDistanceFromId(event.target.value)}>{distanceVenues.map(({ venue }) => <option key={venue.id} value={venue.id}>{venue.tags.name}</option>)}</select></label>
							<label>To <select value={distanceTo?.venue.id ?? ""} onChange={(event) => setDistanceToId(event.target.value)}>{distanceVenues.map(({ venue }) => <option key={venue.id} value={venue.id}>{venue.tags.name}</option>)}</select></label>
							<p>{shortlistDistance === undefined ? "Distance unavailable." : `${shortlistDistance < 1000 ? `${Math.round(shortlistDistance)} m` : `${(shortlistDistance / 1000).toFixed(1)} km`} in a straight line · roughly ${Math.max(1, Math.round(shortlistDistance * 1.3 / 80))} min walk. The walking time is an estimate, not a routed journey.`}</p>
						</div>
					)}
					{!hasSearched ? (
						<p className="loading-message">Loading the shared shortlist…</p>
					) : searchedTypes.map((type) => {
						const entries = shortlistedVenuesByType(type);
						const voteCount = shortlist.reduce((total, item) => total + item.votes[type], 0);
						return (
							<section className="shortlist-category" key={type} aria-labelledby={`shortlist-${type}-heading`}>
								<div className="category-heading">
									<h3 id={`shortlist-${type}-heading`}>{venueTypeLabels[type]}</h3>
									<span>{voteCount} {voteCount === 1 ? "vote" : "votes"}</span>
								</div>
								{entries.length ? (
									<div className="venue-list">
										{entries.map(({ item, venue }) => renderVenueCard(venue, type, item))}
									</div>
								) : <p className="category-empty">No {venueTypeLabels[type].toLowerCase()} venues shortlisted yet.</p>}
							</section>
						);
					})}
				</section>
			)}

			{embedded ? (
				<header className="vf-heading">
					<p className="eyebrow">Venues</p>
					<h2>{shareId ? "Search again" : "Find the venue"}</h2>
					<p>Search activities, food and drinks near the party. Your search becomes the party’s shared shortlist.</p>
				</header>
			) : (
				<header className="vf-hero">
					<p className="eyebrow">A little planning, a lot of festive cheer</p>
					<h1>Find your night-out spot</h1>
					<p className="hero-copy">
						Discover places for your team’s Christmas celebration, all in one easy search.
					</p>
					<p className="vf-hero-upsell">Planning the whole party? <Link to="/">Create a Christmas Do</Link> to keep the date, guests and venue votes in one place.</p>
				</header>
			)}

			<div className="vf-main">
				<section className="search-panel" aria-labelledby="search-title">
					<div className="section-heading">
						<p className="step-label">Plan your evening</p>
						<h2 id="search-title">What does your group have in mind?</h2>
					</div>
					<form onSubmit={searchVenues} className="search-form">
						<div className="form-group prompt-field">
							<label htmlFor="searchPrompt">Describe the night you’re planning</label>
							<textarea
								id="searchPrompt"
								value={prompt}
								onChange={(event) => handlePromptChange(event.target.value)}
								maxLength={500}
								aria-describedby="prompt-hint prompt-interpretation"
								placeholder="e.g. Indoor sports activities with options for beer and wine, a mid-range budget, and some Lebanese food"
							/>
							<p className="field-hint" id="prompt-hint">
								Tell us what you’d enjoy; choose the search location and group size below. Up to 500 characters. Your description is sent to Cloudflare Workers AI for filter suggestions.
							</p>
							<button type="button" className="refresh-button" disabled={!prompt.trim() || interpreting || loading} onClick={interpretForReview}>{interpreting ? "Interpreting…" : "Interpret description"}</button>
							<div className="search-interpretation" id="prompt-interpretation">
								{prompt.trim() ? (
									<IntentPanel intent={promptIntent} prompt={prompt} status={interpretationStatus} onChange={editIntent} />
								) : <p>Describe your plans or choose categories below. You can review suggestions before searching.</p>}
							</div>
						</div>
						<div className="input-row">
							<LocationCombobox
								id="location"
								className="form-group location-field"
								label="Suggested location"
								hint="Suggestions are towns and cities; you can also type a full address and search without selecting a suggestion."
								value={location}
								selected={selectedLocation}
								onValueChange={(text) => {
									setLocation(text);
									setSelectedLocation(undefined);
									setAnchor(undefined);
									setTownReturn(undefined);
								}}
								onSelect={(place) => {
									setLocation(place.label);
									setSelectedLocation(place);
									setAnchor(undefined);
									setTownReturn(undefined);
								}}
								placeholder="e.g. Manchester, UK"
								required={!anchor}
							/>
							<div className="form-group group-size-field">
								<label htmlFor="groupSize">Group size</label>
								<div className="number-input-wrap">
									<input
										id="groupSize"
										type="number"
										value={groupSize}
										onChange={(event) => {
											setGroupSize(event.target.value);
											setGroupSizeEdited(true);
										}}
										min="1"
										max="10000"
										step="1"
										inputMode="numeric"
										required
									/>
									<span>people</span>
								</div>
							</div>
							<div className="form-group radius-field">
								<label htmlFor="radiusKm">Search radius</label>
								<select id="radiusKm" value={radiusKm} onChange={(event) => setRadiusKm(Number(event.target.value))}>
									{radiusOptions.map((radius) => <option value={radius} key={radius}>{formatRadius(radius)}</option>)}
								</select>
							</div>
						</div>
						{anchor && <AnchorBanner anchor={anchor} radiusKm={radiusKm} townLabel={backLabel} disabled={loading} onBack={() => void backToTown()} />}
						<PlanAnchorPicker options={anchorOptions} disabled={loading || interpreting}
							onPick={(option) => void searchNear(option.anchor, option.type)} />

						<fieldset className="form-group type-fieldset">
							<legend>Search separately for</legend>
							<p className="field-hint">Suggested by your request; adjust these lists as needed.</p>
							<div className="checkbox-group">
								{(Object.keys(venueTypeLabels) as Array<keyof typeof venueTypeLabels>).map((type) => (
									<label className="type-option" key={type}>
										<input
											type="checkbox"
											checked={types[type]}
											onChange={() => handleTypeChange(type)}
										/>
										<span className="checkbox-mark" aria-hidden="true" />
										<span>{venueTypeLabels[type]}</span>
									</label>
								))}
							</div>
						</fieldset>

						<button className="search-button" type="submit" disabled={loading || interpreting}>
							{loading ? "Searching nearby places…" : anchor ? `Find venues near ${anchor.name}` : "Find venues"}
							<span aria-hidden="true">→</span>
						</button>
						<p className="privacy-note">Your request is saved with the shareable search, so avoid personal or confidential details.</p>
						<p className="privacy-note">Geoapify’s free plan requires an API key; searches use daily credits.</p>
					</form>
				</section>

				{error && <p className="alert alert-error" role="alert">{error}</p>}

				<section className="results" aria-label="Venue search results" aria-live="polite" ref={resultsRef} tabIndex={-1}>
					{loading && <p className="loading-message">{anchor ? `Looking for places near ${anchor.name}…` : `Looking for places around ${location.trim()}…`}</p>}
					{!hasSearched && <p className="results-prompt">Venue suggestions appear here in separate lists for each category, ordered by capacity suitability and distance.</p>}
					{!loading && hasSearched && !error && allResults.length === 0 && (
						<div className="empty-state">
							<h2>No named venues found nearby</h2>
							<p>Try a larger search radius, a nearby town or city, or different venue types.</p>
						</div>
					)}
					{!loading && shareError && !shareId && <p className="alert alert-error share-error" role="alert">{shareError}</p>}
					{hasSearched && !loading && searchedCoordinates && (
						<>
							<div className="results-heading">
								<div>
									<p className="step-label">Venue options</p>
									<h2 id="results-title">Results by category</h2>
								</div>
								<p className="results-context">{mapCenter ? `Around the last map centre · within ${formatRadius(searchedRadiusKm)}`
									: searchedAnchor ? anchorContext(searchedAnchor, searchedRadiusKm)
									: `Near ${searchedLocation} · within ${formatRadius(searchedRadiusKm)}`}</p>
							</div>
							{(searchedAnchor || townReturn) && (
								<div className="cluster">
									<BackToTownButton townLabel={backLabel} disabled={loading} onBack={() => void backToTown()} />
								</div>
							)}
							<div className="results-view-toggle" role="group" aria-label="Results view">
								<button type="button" className={resultsView === "list" ? "active" : ""} aria-pressed={resultsView === "list"} onClick={() => setResultsView("list")}>List view</button>
								<button type="button" className={resultsView === "map" ? "active" : ""} aria-pressed={resultsView === "map"} onClick={() => setResultsView("map")}>Map view</button>
							</div>
							<p className="results-disclaimer">
								Showing separate lists for {selectedLabels.join(", ")}. Up to 20 results per category are returned within the chosen radius, not every venue in the city. Geoapify does not provide dependable ratings. Known capacities below {searchedGroupSize} are omitted; confirm prices and group bookings directly.
							</p>
							{searchedPrompt && <p className="results-request">Your request: {searchedPrompt}</p>}
							{searchedIntent.referenceVenues?.length ? <p className="results-request">Best matches for {searchedIntent.referenceVenues.map(({ name }) => name).join(", ")} are listed first; those venues themselves are left out.</p> : null}
							{searchedIntent.limitations.length > 0 && (
								<ul className="results-limitations" aria-label="Preferences not verified by place data">
									{searchedIntent.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}
								</ul>
							)}
							{!shareId && shareError && <p className="share-warning" role="status">Results are shown, but sharing is currently unavailable.</p>}
							{resultsView === "map" && searchedCoordinates ? (
								<>
								<p role="status">{mapLoading ? "Updating venues around the map centre…" : mapError || "Move the map to search nearby; the panel shows venues in view."}</p>
								{mapError && <button type="button" className="refresh-button" onClick={() => setMapRetry((value) => value + 1)}>Retry area search</button>}
								<ResultsMap
									key={`${searchedCoordinates.lat},${searchedCoordinates.lon},${shareId}`}
									venues={mapVenues}
									center={mapCenter ?? searchedCoordinates}
									onViewportChange={handleViewportChange}
									anchor={searchedAnchor}
									renderVenueCard={(venue, type) => renderVenueCard(
										venue,
										type,
										shortlist.find((item) => item.venueId === venue.id),
									)}
								/>
								</>
							) : searchedTypes.map((type) => (
								<section className="category-results" key={type} aria-labelledby={`${type}-heading`}>
									<div className="category-heading">
										<h3 id={`${type}-heading`}>{venueTypeLabels[type]}</h3>
										<span>{results[type].length} {results[type].length === 1 ? "venue" : "venues"}</span>
									</div>
									{results[type].length ? (
										<div className="venue-list">
											{results[type].map((venue) => renderVenueCard(
												venue,
												type,
												shortlist.find((item) => item.venueId === venue.id),
											))}
										</div>
									) : <p className="category-empty">No matches in this category within {formatRadius(searchedRadiusKm)}{searchedAnchor ? ` of ${searchedAnchor.name}` : ""}.</p>}
								</section>
							))}
						</>
					)}
				</section>
			</div>

			<p className="vf-footnote">Capacities and details may be missing or out of date. Always confirm group bookings directly.</p>
		</div>
	);
}

