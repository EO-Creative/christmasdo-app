import { useId, useMemo, useState, type FormEvent } from "react";
import {
	datesForWeekdays, isPastIsoDate, MAX_DATE_OPTION_LABEL, MONTH_LONG, WEEKDAY_LONG, WEEKDAY_SHORT,
	type DatePollOption, type DatePollView,
} from "../../shared/date-poll.ts";
import { errorMessage } from "../lib/api";
import { formatLongDate, formatShortDate } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import { datesPath, describeOptionTime, fromDateTimeLocal, toDateTimeLocal } from "./date-poll-client";

interface AdminProps {
	view: DatePollView;
	/** Today's local date, YYYY-MM-DD. */
	today: string;
	/** Runs a request returning the fresh poll view and applies it (latest response wins). */
	perform: (request: () => Promise<DatePollView>) => Promise<DatePollView>;
}

/** Monday-first weekday order for the quick-add checkboxes (values are 0 = Sunday … 6 = Saturday). */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Organiser tools: add dates (single or quick-add), deadline, close/reopen, lock in, remove. */
export function DatePollAdmin({ view, today, perform }: AdminProps) {
	const { partyId, api, refresh } = usePartyContext();
	const [busy, setBusy] = useState("");
	const [status, setStatus] = useState<{ tone: "success" | "error"; text: string }>();
	const room = view.maxOptions - view.options.length;

	/** Runs an organiser action that returns the fresh poll view. */
	const run = async (key: string, request: () => Promise<DatePollView>, success: string): Promise<boolean> => {
		setBusy(key);
		setStatus(undefined);
		try {
			await perform(request);
			setStatus({ tone: "success", text: success });
			return true;
		} catch (caught) {
			setStatus({ tone: "error", text: errorMessage(caught, "That didn’t work. Please try again.") });
			return false;
		} finally {
			setBusy("");
		}
	};

	const addDates = (dates: string[], startTime: string, label: string) => run("add",
		() => api<DatePollView>(`${datesPath(partyId)}/options`, {
			method: "POST",
			json: { ...(dates.length === 1 ? { date: dates[0] } : { dates }), startTime: startTime || null, label: label.trim() || null },
		}),
		dates.length === 1 ? `Added ${formatShortDate(dates[0])}.` : `Added ${dates.length} dates.`);

	const removeOption = (option: DatePollOption) => {
		const replies = option.counts.yes + option.counts.maybe + option.counts.no;
		if (replies > 0 && !window.confirm(`Remove ${formatShortDate(option.date)}? ${replies} ${replies === 1 ? "reply" : "replies"} for it will be lost.`)) return;
		void run(`remove:${option.id}`, () => api<DatePollView>(`${datesPath(partyId)}/options/${option.id}`, { method: "DELETE" }),
			`Removed ${formatShortDate(option.date)}.`);
	};

	const lockIn = async (option: DatePollOption) => {
		const ok = await run(`lock:${option.id}`, () => api<DatePollView>(`${datesPath(partyId)}/lock`, { method: "POST", json: { optionId: option.id } }),
			`Locked in ${formatLongDate(option.date)}. The countdown has started!`);
		if (ok) await refresh();
	};

	const setPollStatus = (next: "open" | "closed") => run(`status`,
		() => api<DatePollView>(datesPath(partyId), { method: "PATCH", json: { status: next } }),
		next === "open" ? "The poll is open again." : "The poll is closed. Nobody can change their answers.");

	const setDeadline = (deadline: number | null) => run("deadline",
		() => api<DatePollView>(datesPath(partyId), { method: "PATCH", json: { deadline } }),
		deadline === null ? "Deadline removed." : "Deadline set.");

	return (
		<section className="card dates-admin" aria-labelledby="dates-admin-heading">
			<div className="card-header">
				<h2 id="dates-admin-heading"><span aria-hidden="true">🎩 </span>Organiser tools</h2>
				<span className="pill">{view.options.length} / {view.maxOptions} dates</span>
			</div>
			<div className={status?.tone === "error" ? "alert alert-error" : status ? "alert alert-success" : "dates-admin-status"} role="status" aria-live="polite">
				{status?.text}
			</div>

			{view.poll.status === "open" ? (
				<div className="dates-admin-grid">
					<SingleDateForm today={today} disabled={busy !== "" || room <= 0} onAdd={addDates} />
					<QuickAddForm view={view} today={today} disabled={busy !== "" || room <= 0} onAdd={addDates} />
				</div>
			) : (
				<p className="field-hint">Reopen the poll to add more dates.</p>
			)}
			{room <= 0 && <p className="field-hint">The poll is full ({view.maxOptions} dates). Remove a date to add another.</p>}

			{view.options.length > 0 && (
				<RankedOptions view={view} today={today} busy={busy} onLock={lockIn} onRemove={removeOption} />
			)}

			<div className="dates-admin-row">
				{/* Keyed by the server deadline so the input resyncs whenever it changes (here or elsewhere). */}
				<DeadlineForm key={view.poll.deadline ?? "none"} view={view} disabled={busy !== ""} onSave={setDeadline} />
				<div className="dates-admin-close">
					<h3>Poll status</h3>
					<p className="field-hint">{view.poll.status === "open"
						? "Close the poll to freeze everyone’s answers."
						: view.poll.chosenOptionId ? "Reopening unlocks the date (the party date stays until you lock in again)." : "The poll is closed."}
						{view.poll.status === "closed" && view.poll.deadline !== null && view.poll.deadline <= Date.now() && " Its deadline has passed, so reopening removes it."}</p>
					<button type="button" className="btn btn-secondary btn-sm" disabled={busy !== ""}
						onClick={() => void setPollStatus(view.poll.status === "open" ? "closed" : "open")}>
						{view.poll.status === "open" ? "Close the poll" : "Reopen the poll"}
					</button>
				</div>
			</div>
		</section>
	);
}

function SingleDateForm({ today, disabled, onAdd }: {
	today: string;
	disabled: boolean;
	onAdd: (dates: string[], startTime: string, label: string) => Promise<boolean>;
}) {
	const id = useId();
	const [date, setDate] = useState("");
	const [time, setTime] = useState("");
	const [label, setLabel] = useState("");

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (!date) return;
		if (await onAdd([date], time, label)) {
			setDate("");
			setLabel("");
		}
	};

	return (
		<form className="dates-admin-form" onSubmit={submit}>
			<h3>Add a date</h3>
			<div className="field">
				<label htmlFor={`${id}-date`}>Date</label>
				<input id={`${id}-date`} type="date" required min={today} value={date} onChange={(event) => setDate(event.target.value)} />
				{date && isPastIsoDate(date, today) && <p className="field-hint dates-warning">That date has already passed.</p>}
			</div>
			<div className="dates-admin-pair">
				<div className="field">
					<label htmlFor={`${id}-time`}>Start time <span className="optional">(optional)</span></label>
					<input id={`${id}-time`} type="time" value={time} onChange={(event) => setTime(event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${id}-label`}>Note <span className="optional">(optional)</span></label>
					<input id={`${id}-label`} type="text" maxLength={MAX_DATE_OPTION_LABEL} placeholder="e.g. Lunch" value={label}
						onChange={(event) => setLabel(event.target.value)} />
				</div>
			</div>
			<button type="submit" className="btn btn-primary btn-sm" disabled={disabled || !date}>Add date</button>
		</form>
	);
}

/** "Every Thursday and Friday in December": pick a month and weekdays, preview, then add. */
function QuickAddForm({ view, today, disabled, onAdd }: {
	view: DatePollView;
	today: string;
	disabled: boolean;
	onAdd: (dates: string[], startTime: string, label: string) => Promise<boolean>;
}) {
	const id = useId();
	const months = useMemo(() => {
		const [year, month] = today.split("-").map(Number);
		return Array.from({ length: 12 }, (_, offset) => {
			const index = month - 1 + offset;
			const value = { year: year + Math.floor(index / 12), month: (index % 12) + 1 };
			return { ...value, key: `${value.year}-${String(value.month).padStart(2, "0")}`, label: `${MONTH_LONG[value.month - 1]} ${value.year}` };
		});
	}, [today]);
	// Default to December when it's still ahead this year (it's a Christmas party after all).
	const [monthKey, setMonthKey] = useState(() => months.find((month) => month.month === 12)?.key ?? months[0].key);
	const [weekdays, setWeekdays] = useState<number[]>([4, 5]);
	const [time, setTime] = useState("");
	const [excluded, setExcluded] = useState<Set<string>>(() => new Set());

	const selectedMonth = months.find((month) => month.key === monthKey) ?? months[0];
	const existing = useMemo(() => new Set(view.options.filter((option) => (option.startTime ?? "") === time).map((option) => option.date)), [view.options, time]);
	const candidates = datesForWeekdays(selectedMonth.year, selectedMonth.month, weekdays)
		.filter((date) => !isPastIsoDate(date, today));
	const fresh = candidates.filter((date) => !existing.has(date));
	const chosen = fresh.filter((date) => !excluded.has(date));
	const room = view.maxOptions - view.options.length;

	const toggleWeekday = (day: number) => setWeekdays((current) => current.includes(day) ? current.filter((value) => value !== day) : [...current, day]);
	const toggleDate = (date: string) => setExcluded((current) => {
		const next = new Set(current);
		if (next.has(date)) next.delete(date);
		else next.add(date);
		return next;
	});

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		if (chosen.length === 0 || chosen.length > room) return;
		if (await onAdd(chosen, time, "")) setExcluded(new Set());
	};

	return (
		<form className="dates-admin-form dates-quick" onSubmit={submit}>
			<h3>Quick add</h3>
			<p className="field-hint">Every chosen weekday in a month, e.g. every Thursday &amp; Friday in December.</p>
			<div className="dates-admin-pair">
				<div className="field">
					<label htmlFor={`${id}-month`}>Month</label>
					<select id={`${id}-month`} value={monthKey} onChange={(event) => { setMonthKey(event.target.value); setExcluded(new Set()); }}>
						{months.map((month) => <option key={month.key} value={month.key}>{month.label}</option>)}
					</select>
				</div>
				<div className="field">
					<label htmlFor={`${id}-time`}>Start time <span className="optional">(optional)</span></label>
					<input id={`${id}-time`} type="time" value={time} onChange={(event) => setTime(event.target.value)} />
				</div>
			</div>
			<fieldset className="dates-weekdays">
				<legend className="field-label">Weekdays</legend>
				{WEEKDAY_ORDER.map((day) => (
					<label key={day} className="dates-chip">
						<input type="checkbox" checked={weekdays.includes(day)} onChange={() => toggleWeekday(day)} />
						<span><abbr title={WEEKDAY_LONG[day]}>{WEEKDAY_SHORT[day]}</abbr></span>
					</label>
				))}
			</fieldset>

			<fieldset className="dates-preview">
				<legend className="field-label">Preview <span className="optional">(untick any you don’t want)</span></legend>
				{candidates.length === 0 ? (
					<p className="field-hint">{weekdays.length === 0 ? "Pick at least one weekday." : "No upcoming dates match. Try another month."}</p>
				) : (
					<div className="dates-preview-list">
						{candidates.map((date) => {
							const already = existing.has(date);
							return (
								<label key={date} className={already ? "dates-chip is-added" : "dates-chip"}>
									<input type="checkbox" checked={already || !excluded.has(date)} disabled={already} onChange={() => toggleDate(date)} />
									<span>{formatShortDate(date)}{already && <span className="visually-hidden"> (already in the poll)</span>}</span>
								</label>
							);
						})}
					</div>
				)}
			</fieldset>
			{chosen.length > room && <p className="field-hint dates-warning">That’s {chosen.length} dates but there’s only room for {room} more. Untick a few.</p>}
			<button type="submit" className="btn btn-primary btn-sm" disabled={disabled || chosen.length === 0 || chosen.length > room}>
				{chosen.length === 0 ? "Nothing new to add" : `Add ${chosen.length} ${chosen.length === 1 ? "date" : "dates"}`}
			</button>
		</form>
	);
}

function DeadlineForm({ view, disabled, onSave }: {
	view: DatePollView;
	disabled: boolean;
	onSave: (deadline: number | null) => Promise<boolean>;
}) {
	const id = useId();
	const [value, setValue] = useState(() => view.poll.deadline ? toDateTimeLocal(view.poll.deadline) : "");
	const [error, setError] = useState("");

	const submit = (event: FormEvent) => {
		event.preventDefault();
		const deadline = fromDateTimeLocal(value);
		if (deadline === undefined) {
			setError("Choose a date and time.");
			return;
		}
		if (deadline <= Date.now()) {
			setError("Choose a time in the future.");
			return;
		}
		setError("");
		void onSave(deadline);
	};

	return (
		<form className="dates-admin-deadline" onSubmit={submit} noValidate>
			<h3>Reply deadline</h3>
			<div className="field">
				<label htmlFor={`${id}-deadline`}>Answers close at <span className="optional">(optional)</span></label>
				<input id={`${id}-deadline`} type="datetime-local" value={value} aria-describedby={`${id}-deadline-error`}
					onChange={(event) => setValue(event.target.value)} />
				<p id={`${id}-deadline-error`} className="field-error" role="alert">{error}</p>
			</div>
			<div className="cluster">
				<button type="submit" className="btn btn-secondary btn-sm" disabled={disabled || !value}>Set deadline</button>
				{view.poll.deadline !== null && (
					<button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={() => { setValue(""); void onSave(null); }}>
						Remove deadline
					</button>
				)}
			</div>
		</form>
	);
}

/** Options best first with lock-in (two-step confirmation) and remove. */
function RankedOptions({ view, today, busy, onLock, onRemove }: {
	view: DatePollView;
	today: string;
	busy: string;
	onLock: (option: DatePollOption) => Promise<void>;
	onRemove: (option: DatePollOption) => void;
}) {
	const [confirming, setConfirming] = useState("");
	const byId = new Map(view.options.map((option) => [option.id, option]));
	const ranked = view.ranking.map((id) => byId.get(id)).filter((option): option is DatePollOption => option !== undefined);

	return (
		<div className="dates-ranked">
			<h3>Lock in the date</h3>
			<p className="field-hint">Best first: ✓ counts 2 points and ~ counts 1; fewer ✗ wins a tie. Locking in sets the party date and closes the poll.</p>
			<ol className="dates-ranked-list">
				{ranked.map((option) => {
					const chosen = option.id === view.poll.chosenOptionId;
					const past = isPastIsoDate(option.date, today);
					return (
						<li key={option.id} className={chosen ? "is-chosen" : option.best ? "is-best" : undefined}>
							<div className="dates-ranked-info">
								<span className="dates-ranked-rank"><span className="visually-hidden">Rank </span>{option.rank}</span>
								<span>
									<strong>{formatShortDate(option.date)}</strong>
									{describeOptionTime(option) && <span className="dates-ranked-meta"> · {describeOptionTime(option)}</span>}
									<span className="dates-ranked-meta"> · ✓ {option.counts.yes} ~ {option.counts.maybe} ✗ {option.counts.no}</span>
									{option.worksForEveryone && <span className="pill pill-primary">Works for everyone</span>}
									{past && <span className="pill dates-past">Past date</span>}
									{chosen && <span className="pill pill-gold">Locked in</span>}
								</span>
							</div>
							{confirming === option.id ? (
								<div className="dates-confirm" role="group" aria-label={`Confirm ${formatShortDate(option.date)}`}>
									<p>Lock in <strong>{formatLongDate(option.date)}</strong>?{past && " It’s in the past!"} This closes the poll and sets the party date.</p>
									<div className="cluster">
										<button type="button" className="btn btn-festive btn-sm" disabled={busy !== ""} autoFocus
											onClick={() => { void onLock(option).then(() => setConfirming("")); }}>
											{busy === `lock:${option.id}` ? "Locking in…" : <>Yes, lock it in <span aria-hidden="true">🎉</span></>}
										</button>
										<button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirming("")}>Cancel</button>
									</div>
								</div>
							) : (
								<div className="dates-ranked-actions">
									{!chosen && (
										<button type="button" className="btn btn-secondary btn-sm" disabled={busy !== ""} onClick={() => setConfirming(option.id)}>
											Lock in
										</button>
									)}
									{!chosen && (
										<button type="button" className="btn btn-ghost btn-sm" disabled={busy !== ""} onClick={() => onRemove(option)}
											aria-label={`Remove ${formatShortDate(option.date)}${option.startTime ? ` at ${option.startTime}` : ""}`}>
											Remove
										</button>
									)}
								</div>
							)}
						</li>
					);
				})}
			</ol>
		</div>
	);
}
