import { useMemo } from "react";
import {
	buildDatePollView, deadlineCountdown, isPastIsoDate, localIsoDate, nextDateAnswer,
	type DateAnswer, type DatePollOption, type DatePollView,
} from "../../shared/date-poll.ts";
import { Link } from "../components/Link";
import { formatLongDate, formatShortDate, formatTimestamp } from "../lib/format";
import { useMediaQuery, useNow } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import { DatePollAdmin } from "./DatePollAdmin";
import { answerLabels, answerSymbols, describeOptionTime, joinNames } from "./date-poll-client";
import { useDatePollSync, type SaveState } from "./useDatePollSync";
import "./dates.css";

/** The Dates tab: a Doodle-style availability poll for choosing the party date. */
export function DatesTab() {
	const { isAdmin, tabHref } = usePartyContext();
	const now = useNow(30_000);
	const wide = useMediaQuery("(min-width: 760px)");
	const { server, mine, save, loadError, load, cycle, retry, perform } = useDatePollSync();
	const flush = retry;

	/** The server view with my local (optimistic) answers applied and re-ranked. */
	const view = useMemo(() => {
		if (!server) return undefined;
		return buildDatePollView({
			poll: server.poll,
			options: server.options,
			members: server.members.map((member) => member.id === server.myMemberId ? { ...member, answers: mine } : member),
			myMemberId: server.myMemberId,
			now: now.getTime(),
		});
	}, [server, mine, now]);

	if (!view) {
		return loadError ? (
			<div className="alert alert-error" role="alert">
				<span>{loadError}</span>
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => void load()}>Try again</button>
			</div>
		) : <p className="loading-card" role="status">Checking the calendar…</p>;
	}

	const today = localIsoDate(now);
	const chosen = view.options.find((option) => option.id === view.poll.chosenOptionId);
	const best = view.options.filter((option) => option.best);
	const canAnswer = view.poll.acceptingAnswers && view.myMemberId !== null;
	const myCount = Object.keys(view.myAnswers).length;
	const unanswered = view.options.filter((option) => !view.myAnswers[option.id]);

	return (
		<div className="dates-tab stack">
			{chosen && <LockedBanner option={chosen} overviewHref={tabHref("overview")} />}

			<section className="card dates-intro" aria-labelledby="dates-heading">
				<div className="card-header">
					<h2 id="dates-heading">{chosen ? "How the vote went" : "When can everyone make it?"}</h2>
					<PollStatusPill view={view} now={now.getTime()} />
				</div>
				{!chosen && (
					<p className="card-lead">
						{view.options.length === 0
							? "No candidate dates yet."
							: canAnswer
								? "Tap each date to cycle through ✓ yes, ~ maybe and ✗ no (once more clears it). Your answers save automatically."
								: "Answers are closed for now. Here’s how everyone replied."}
					</p>
				)}
				<div className="dates-summary">
					<p>
						<strong>{view.respondedCount} of {view.memberCount}</strong> {view.memberCount === 1 ? "person has" : "people have"} replied
						{best.length > 0 && !chosen && <> · Best so far <strong>{best.map((option) => formatShortDate(option.date)).join(" or ")}</strong></>}
					</p>
					{view.pending.length > 0 && view.options.length > 0 && !chosen && (
						<p className="dates-pending">Still waiting on {joinNames(view.pending.map((member) => member.name))}.</p>
					)}
				</div>
				{canAnswer && view.options.length > 0 && myCount < view.options.length && (
					<p className="dates-nudge">
						<span aria-hidden="true">✍️ </span>You’ve answered {myCount} of {view.options.length} dates.
						{unanswered.length > 0 && unanswered.length < view.options.length && <> Next up: {formatShortDate(unanswered[0].date)}.</>}
					</p>
				)}
				<SaveStatus save={save} onRetry={() => void flush()} />
			</section>

			{view.options.length === 0 ? (
				<div className="card empty-state dates-empty">
					<p className="empty-state-icon" aria-hidden="true">📅</p>
					<h2>No dates on the table yet</h2>
					<p>{isAdmin
						? "Suggest a few candidate dates below. Try the quick-add helper for “every Thursday and Friday in December”."
						: "The organiser hasn’t suggested any dates yet. Check back soon. The mince pies can wait."}</p>
				</div>
			) : wide ? (
				<AvailabilityMatrix view={view} today={today} canAnswer={canAnswer} onAnswer={cycle} />
			) : (
				<AvailabilityCards view={view} today={today} canAnswer={canAnswer} onAnswer={cycle} />
			)}

			{isAdmin && <DatePollAdmin view={view} today={today} perform={perform} />}
		</div>
	);
}

function PollStatusPill({ view, now }: { view: DatePollView; now: number }) {
	if (view.poll.chosenOptionId) return <span className="pill pill-gold">Date locked</span>;
	if (view.poll.status === "closed") return <span className="pill">Poll closed</span>;
	if (view.poll.deadline !== null) {
		const label = deadlineCountdown(view.poll.deadline, now);
		return (
			<span className={now > view.poll.deadline ? "pill" : "pill pill-festive"} title={formatTimestamp(view.poll.deadline)}>
				<span aria-hidden="true">⏳ </span>{label}
			</span>
		);
	}
	return <span className="pill pill-primary">Poll open</span>;
}

function SaveStatus({ save, onRetry }: { save: SaveState; onRetry: () => void }) {
	return (
		<div className="dates-save" role="status" aria-live="polite">
			{save.status === "saving" && <span className="dates-save-pending">Saving your answers…</span>}
			{save.status === "saved" && <span className="dates-save-done"><span aria-hidden="true">✓ </span>Saved</span>}
			{save.status === "error" && (
				<span className="dates-save-error">
					{save.message}
					<button type="button" className="btn btn-ghost btn-sm" onClick={onRetry}>Retry</button>
				</span>
			)}
		</div>
	);
}

function LockedBanner({ option, overviewHref }: { option: DatePollOption; overviewHref: string }) {
	return (
		<section className="card dates-locked" aria-labelledby="dates-locked-heading">
			<div className="dates-confetti" aria-hidden="true">
				{Array.from({ length: 12 }, (_, index) => <span key={index} />)}
			</div>
			<p className="dates-locked-emoji" aria-hidden="true">🎉</p>
			<p className="eyebrow">It’s a date!</p>
			<h2 id="dates-locked-heading">{formatLongDate(option.date)}</h2>
			<p className="dates-locked-meta">
				{describeOptionTime(option) && `${describeOptionTime(option)} · `}
				{option.counts.yes} can make it{option.counts.maybe > 0 && `, ${option.counts.maybe} maybe`}.
			</p>
			<Link to={overviewHref} className="btn btn-festive">See the countdown</Link>
		</section>
	);
}

interface GridProps {
	view: DatePollView;
	today: string;
	canAnswer: boolean;
	/** Advances my answer for that date to the next state (yes → maybe → no → unanswered). */
	onAnswer: (optionId: string) => void;
}

/**
 * My answer for one date: a button that cycles ✓ → ~ → ✗ → unanswered. Its accessible name starts
 * with the visible text ("Yes", "Reply", …) followed by the date, so voice control matches it.
 */
function AnswerToggle({ option, answer, disabled, onAnswer, size = "md" }: {
	option: DatePollOption;
	answer: DateAnswer | undefined;
	disabled: boolean;
	onAnswer: GridProps["onAnswer"];
	size?: "md" | "lg";
}) {
	const state = answer ?? "unset";
	const next = nextDateAnswer(answer);
	return (
		<button
			type="button"
			className={`dates-toggle dates-toggle-${state} dates-toggle-${size}`}
			disabled={disabled}
			title={disabled ? undefined : `Change to ${next ? answerLabels[next].toLowerCase() : "no reply"}`}
			onClick={() => onAnswer(option.id)}
		>
			<span className="dates-toggle-symbol" aria-hidden="true">{answer ? answerSymbols[answer] : "?"}</span>
			<span className="dates-toggle-text">{answer ? answerLabels[answer] : "Reply"}</span>
			<span className="visually-hidden">
				{`, ${formatLongDate(option.date)}${option.startTime ? ` at ${option.startTime}` : ""}`}
				{!answer && " (not answered yet)"}
			</span>
		</button>
	);
}

function AnswerMark({ answer, name }: { answer: DateAnswer | undefined; name: string }) {
	return (
		<span className={`dates-mark dates-mark-${answer ?? "unset"}`} title={`${name}: ${answer ? answerLabels[answer] : "no reply"}`}>
			<span aria-hidden="true">{answer ? answerSymbols[answer] : "·"}</span>
			<span className="visually-hidden">{answer ? answerLabels[answer] : "No reply"}</span>
		</span>
	);
}

function OptionBadges({ option, today, chosen }: { option: DatePollOption; today: string; chosen: boolean }) {
	return (
		<span className="dates-badges">
			{chosen && <span className="pill pill-gold">Locked in</span>}
			{option.worksForEveryone && <span className="pill pill-primary">Works for everyone</span>}
			{isPastIsoDate(option.date, today) && <span className="pill dates-past">Past date</span>}
		</span>
	);
}

function Tally({ option }: { option: DatePollOption }) {
	const total = option.counts.yes + option.counts.maybe + option.counts.no;
	const width = (count: number) => `${total ? (count / total) * 100 : 0}%`;
	return (
		<div className="dates-tally">
			<div className="dates-tally-bar" aria-hidden="true">
				<span className="dates-tally-yes" style={{ width: width(option.counts.yes) }} />
				<span className="dates-tally-maybe" style={{ width: width(option.counts.maybe) }} />
				<span className="dates-tally-no" style={{ width: width(option.counts.no) }} />
			</div>
			<p className="dates-tally-counts">
				<span className="dates-count-yes">✓ {option.counts.yes}</span>
				<span className="dates-count-maybe">~ {option.counts.maybe}</span>
				<span className="dates-count-no">✗ {option.counts.no}</span>
				<span className="visually-hidden">: {option.counts.yes} yes, {option.counts.maybe} maybe, {option.counts.no} no</span>
			</p>
		</div>
	);
}

/** Mobile: one card per date with my three-state toggle. */
function AvailabilityCards({ view, today, canAnswer, onAnswer }: GridProps) {
	return (
		<ul className="dates-cards" aria-label="Candidate dates">
			{view.options.map((option) => {
				const chosen = option.id === view.poll.chosenOptionId;
				const [weekday, day, month] = formatShortDate(option.date).split(" ");
				const classes = ["dates-card", option.best && !view.poll.chosenOptionId ? "is-best" : "", chosen ? "is-chosen" : ""].filter(Boolean).join(" ");
				return (
					<li key={option.id} className={classes}>
						{option.best && !view.poll.chosenOptionId && <span className="dates-ribbon"><span aria-hidden="true">★ </span>Best</span>}
						<div className="dates-card-main">
							<div className="dates-calendar" aria-hidden="true">
								<span className="dates-calendar-month">{month}</span>
								<span className="dates-calendar-day">{day}</span>
								<span className="dates-calendar-weekday">{weekday}</span>
							</div>
							<div className="dates-card-body">
								<h3 className="dates-card-title">{formatShortDate(option.date)}</h3>
								{(option.startTime || option.label) && <p className="dates-card-meta">{describeOptionTime(option)}</p>}
								<OptionBadges option={option} today={today} chosen={chosen} />
								<Tally option={option} />
							</div>
							<AnswerToggle option={option} answer={view.myAnswers[option.id]} disabled={!canAnswer} onAnswer={onAnswer} size="lg" />
						</div>
						{option.counts.yes + option.counts.maybe + option.counts.no > 0 && (
							<details className="dates-who">
								<summary>Who replied</summary>
								<dl>
									{(["yes", "maybe", "no"] as const).filter((key) => option.respondents[key].length).map((key) => (
										<div key={key}>
											<dt>{answerSymbols[key]} {answerLabels[key]}</dt>
											<dd>{option.respondents[key].join(", ")}</dd>
										</div>
									))}
								</dl>
							</details>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** Desktop: a Doodle-style members × dates matrix. My row is editable. */
function AvailabilityMatrix({ view, today, canAnswer, onAnswer }: GridProps) {
	const me = view.members.find((member) => member.id === view.myMemberId);
	const others = view.members.filter((member) => member.id !== view.myMemberId);
	return (
		<div className="dates-matrix-wrap card" role="region" aria-label="Availability grid" tabIndex={0}>
			<table className="dates-matrix">
				<caption className="visually-hidden">Who can make each candidate date</caption>
				<thead>
					<tr>
						<th scope="col" className="dates-matrix-corner">Person</th>
						{view.options.map((option) => {
							const chosen = option.id === view.poll.chosenOptionId;
							const best = option.best && !view.poll.chosenOptionId;
							const [weekday, day, month] = formatShortDate(option.date).split(" ");
							return (
								<th key={option.id} scope="col" className={["dates-matrix-date", best ? "is-best" : "", chosen ? "is-chosen" : ""].filter(Boolean).join(" ")}>
									<span className="dates-calendar" aria-hidden="true">
										<span className="dates-calendar-month">{month}</span>
										<span className="dates-calendar-day">{day}</span>
										<span className="dates-calendar-weekday">{weekday}</span>
									</span>
									{best && <span className="dates-ribbon"><span aria-hidden="true">★ </span>Best</span>}
									<span className="visually-hidden">{formatLongDate(option.date)}</span>
									{(option.startTime || option.label) && <span className="dates-matrix-meta">{describeOptionTime(option)}</span>}
									<OptionBadges option={option} today={today} chosen={chosen} />
								</th>
							);
						})}
					</tr>
				</thead>
				<tbody>
					{me && (
						<tr className="dates-matrix-me">
							<th scope="row">{me.name} <span className="pill pill-festive">You</span></th>
							{view.options.map((option) => (
								<td key={option.id}>
									<AnswerToggle option={option} answer={view.myAnswers[option.id]} disabled={!canAnswer} onAnswer={onAnswer} />
								</td>
							))}
						</tr>
					)}
					{others.map((member) => (
						<tr key={member.id}>
							<th scope="row">{member.name}</th>
							{view.options.map((option) => (
								<td key={option.id}><AnswerMark answer={member.answers[option.id]} name={member.name} /></td>
							))}
						</tr>
					))}
				</tbody>
				<tfoot>
					<tr>
						<th scope="row">Tally</th>
						{view.options.map((option) => <td key={option.id}><Tally option={option} /></td>)}
					</tr>
				</tfoot>
			</table>
		</div>
	);
}
