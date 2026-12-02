import { useCallback, useEffect, useRef, useState } from "react";
import { nextDateAnswer, type DateAnswer, type DatePollView } from "../../shared/date-poll.ts";
import { ApiRequestError, errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import { datesPath, putAnswersKeepalive, type PendingAnswers } from "./date-poll-client";

export type SaveState =
	| { status: "idle" | "saving" | "saved" }
	| { status: "error"; message: string };

const SAVE_DELAY_MS = 600;

/** My answers from the server with unsaved local changes laid on top (`null` = cleared). */
function mergeAnswers(answers: Record<string, DateAnswer>, pending: PendingAnswers): Record<string, DateAnswer> {
	const merged = { ...answers };
	for (const [optionId, answer] of Object.entries(pending)) {
		if (answer === null) delete merged[optionId];
		else merged[optionId] = answer;
	}
	return merged;
}

/**
 * Loads the date poll and autosaves my answers.
 *
 * - Taps are debounced, then sent as one PUT. Only one PUT is in flight at a time; changes made
 *   meanwhile stay in `unsaved` and are sent as soon as it completes, so the server always ends up
 *   with the latest answer.
 * - Every request (GET, PUT, organiser action) takes a sequence number when it starts; a response is
 *   applied only if no newer one has been applied already (latest wins).
 * - Unsaved answers are flushed with `fetch(…, { keepalive: true })` when the page is hidden, closed
 *   or the tab unmounts.
 */
export function useDatePollSync() {
	const { partyId, api, browserId } = usePartyContext();
	const [server, setServer] = useState<DatePollView>();
	const [mine, setMine] = useState<Record<string, DateAnswer>>({});
	/** Same as `mine`, updated synchronously so rapid taps always cycle from the latest answer. */
	const mineRef = useRef<Record<string, DateAnswer>>({});
	const [save, setSave] = useState<SaveState>({ status: "idle" });
	const [loadError, setLoadError] = useState("");
	/** Local changes the server has not acknowledged yet. */
	const unsaved = useRef<PendingAnswers>({});
	const inFlight = useRef(false);
	const timer = useRef<number | undefined>(undefined);
	const issuedSeq = useRef(0);
	const appliedSeq = useRef(0);

	/** Applies a view fetched by request `seq` unless a newer response has already been applied. */
	const apply = useCallback((data: DatePollView, seq: number): boolean => {
		if (seq < appliedSeq.current) return false;
		appliedSeq.current = seq;
		setServer(data);
		mineRef.current = mergeAnswers(data.myAnswers, unsaved.current);
		setMine(mineRef.current);
		return true;
	}, []);

	/** Runs a request that returns the poll view, applying it with latest-wins ordering. */
	const perform = useCallback(async (request: () => Promise<DatePollView>): Promise<DatePollView> => {
		const seq = ++issuedSeq.current;
		const data = await request();
		apply(data, seq);
		return data;
	}, [apply]);

	const load = useCallback(async (): Promise<DatePollView | undefined> => {
		try {
			const data = await perform(() => api<DatePollView>(datesPath(partyId)));
			setLoadError("");
			return data;
		} catch (caught) {
			setLoadError(errorMessage(caught, "Could not load the date poll."));
			return undefined;
		}
	}, [api, partyId, perform]);

	/** Forgets pending entries that `payload` carried, unless they changed again since. */
	const acknowledge = (payload: PendingAnswers) => {
		const next = { ...unsaved.current };
		for (const [optionId, answer] of Object.entries(payload)) {
			if (next[optionId] === answer) delete next[optionId];
		}
		unsaved.current = next;
	};

	const flush = useCallback(async () => {
		window.clearTimeout(timer.current);
		if (inFlight.current) return; // The running loop picks up newer changes when its request completes.
		inFlight.current = true;
		try {
			for (;;) {
				const payload = { ...unsaved.current };
				if (Object.keys(payload).length === 0) break;
				setSave({ status: "saving" });
				try {
					await perform(() => api<DatePollView>(`${datesPath(partyId)}/answers`, { method: "PUT", json: { answers: payload } }));
					acknowledge(payload);
					if (Object.keys(unsaved.current).length === 0) setSave({ status: "saved" });
				} catch (caught) {
					const message = errorMessage(caught, "Could not save your answers.");
					if (caught instanceof ApiRequestError && caught.status === 404) {
						// A date was removed: reload, then resend only answers for dates that still exist.
						const fresh = await load();
						if (!fresh) {
							setSave({ status: "error", message });
							break;
						}
						const ids = new Set(fresh.options.map((option) => option.id));
						unsaved.current = Object.fromEntries(Object.entries(unsaved.current).filter(([optionId]) => ids.has(optionId)));
						mineRef.current = mergeAnswers(fresh.myAnswers, unsaved.current);
						setMine(mineRef.current);
						continue;
					}
					if (caught instanceof ApiRequestError && caught.status === 409) {
						// Closed or past the deadline: these answers can't be saved; keep any newer edits.
						acknowledge(payload);
						await load();
					}
					setSave({ status: "error", message });
					break;
				}
			}
		} finally {
			inFlight.current = false;
		}
	}, [api, load, partyId, perform]);

	/** Best-effort save that survives the page being hidden, closed or killed. */
	const flushOnExit = useCallback(() => {
		window.clearTimeout(timer.current);
		if (Object.keys(unsaved.current).length) putAnswersKeepalive(partyId, browserId, unsaved.current);
	}, [browserId, partyId]);

	useEffect(() => {
		let active = true;
		const seq = ++issuedSeq.current;
		api<DatePollView>(datesPath(partyId))
			.then((data) => {
				if (!active) return;
				apply(data, seq);
				setLoadError("");
			})
			.catch((caught) => { if (active) setLoadError(errorMessage(caught, "Could not load the date poll.")); });

		const onVisibility = () => {
			if (document.visibilityState === "hidden") {
				flushOnExit();
			} else if (Object.keys(unsaved.current).length) {
				void flush();
			} else if (!inFlight.current) {
				void load();
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		window.addEventListener("pagehide", flushOnExit);
		return () => {
			active = false;
			document.removeEventListener("visibilitychange", onVisibility);
			window.removeEventListener("pagehide", flushOnExit);
			flushOnExit();
		};
	}, [api, apply, flush, flushOnExit, load, partyId]);

	/** Records my answer for one date (`undefined` clears it) and schedules a save. */
	const answer = useCallback((optionId: string, value: DateAnswer | undefined) => {
		mineRef.current = mergeAnswers(mineRef.current, { [optionId]: value ?? null });
		setMine(mineRef.current);
		unsaved.current = { ...unsaved.current, [optionId]: value ?? null };
		setSave({ status: "saving" });
		window.clearTimeout(timer.current);
		timer.current = window.setTimeout(() => void flush(), SAVE_DELAY_MS);
	}, [flush]);

	/** Advances one date's toggle (yes → maybe → no → unanswered) from the latest local answer. */
	const cycle = useCallback((optionId: string) => answer(optionId, nextDateAnswer(mineRef.current[optionId])), [answer]);

	return { server, mine, save, loadError, load, cycle, retry: flush, perform };
}
