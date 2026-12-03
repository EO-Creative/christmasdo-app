/**
 * Date poll logic shared by the Worker (ranking in API responses) and the client (optimistic
 * re-ranking, quick-add date generation, formatting). Pure functions only; no DOM, no I/O.
 *
 * Poll dates are local calendar dates in `YYYY-MM-DD` form. They are never converted between time
 * zones: every Date built here uses UTC fields purely as a calendar, so "2026-12-12" is always a Friday.
 */

export const DATE_ANSWERS = ["yes", "maybe", "no"] as const;
export type DateAnswer = (typeof DATE_ANSWERS)[number];

/** Most candidate dates one party's poll may hold. */
export const MAX_DATE_OPTIONS = 30;
/** Longest option label (e.g. "Lunch", "After work"). */
export const MAX_DATE_OPTION_LABEL = 60;

export interface DateTally {
	yes: number;
	maybe: number;
	no: number;
}

export interface RankableDateOption {
	id: string;
	date: string;
	startTime: string | null;
	counts: DateTally;
}

export interface DateOptionRanking {
	id: string;
	/** yes × 2 + maybe × 1. */
	score: number;
	/** 1-based competition rank: options equal on score and "no" count share a rank. */
	rank: number;
	/** Ranked first with a positive score (there may be several joint best). */
	best: boolean;
	/** Every member of the party answered yes or maybe (and there is at least one member). */
	worksForEveryone: boolean;
}

export function isDateAnswer(value: unknown): value is DateAnswer {
	return typeof value === "string" && (DATE_ANSWERS as readonly string[]).includes(value);
}

export function scoreDateOption(counts: DateTally): number {
	return counts.yes * 2 + counts.maybe;
}

/** Best first: higher score, then fewer "no" answers, then earlier date, then earlier (or no) start time. */
export function compareDateOptions(first: RankableDateOption, second: RankableDateOption): number {
	return scoreDateOption(second.counts) - scoreDateOption(first.counts)
		|| first.counts.no - second.counts.no
		|| (first.date < second.date ? -1 : first.date > second.date ? 1 : 0)
		|| (first.startTime ?? "").localeCompare(second.startTime ?? "");
}

/**
 * Ranks options best first. `memberCount` is the number of people in the party, used for
 * "works for everyone" (yes + maybe from every member, nobody saying no).
 */
export function rankDateOptions(options: readonly RankableDateOption[], memberCount: number): DateOptionRanking[] {
	const sorted = [...options].sort(compareDateOptions);
	const rankings: DateOptionRanking[] = [];
	sorted.forEach((option, index) => {
		const previous = sorted[index - 1];
		const tiedWithPrevious = previous !== undefined
			&& scoreDateOption(previous.counts) === scoreDateOption(option.counts)
			&& previous.counts.no === option.counts.no;
		const rank = tiedWithPrevious ? rankings[index - 1].rank : index + 1;
		const score = scoreDateOption(option.counts);
		rankings.push({
			id: option.id,
			score,
			rank,
			best: rank === 1 && score > 0,
			worksForEveryone: memberCount > 0 && option.counts.no === 0 && option.counts.yes + option.counts.maybe >= memberCount,
		});
	});
	return rankings;
}

/** Counts answers per option from `{ optionId: answer }` maps (one per member). */
export function tallyAnswers(optionIds: readonly string[], answerMaps: Iterable<Readonly<Record<string, DateAnswer>>>): Map<string, DateTally> {
	const tallies = new Map<string, DateTally>(optionIds.map((id) => [id, { yes: 0, maybe: 0, no: 0 }]));
	for (const answers of answerMaps) {
		for (const [optionId, answer] of Object.entries(answers)) {
			const tally = tallies.get(optionId);
			if (tally && isDateAnswer(answer)) tally[answer] += 1;
		}
	}
	return tallies;
}

/** The next state when tapping the toggle: unanswered → yes → maybe → no → unanswered (cleared). */
export function nextDateAnswer(current: DateAnswer | undefined): DateAnswer | undefined {
	if (current === "yes") return "maybe";
	if (current === "maybe") return "no";
	if (current === "no") return undefined;
	return "yes";
}

const isoPattern = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Calendar date as a UTC Date (so weekday maths never shifts with the viewer's time zone). */
function utcCalendarDate(iso: string): Date | undefined {
	const match = isoPattern.exec(iso);
	if (!match) return undefined;
	const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
	const date = new Date(Date.UTC(year, month - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : undefined;
}

function pad(value: number): string {
	return String(value).padStart(2, "0");
}

/** 0 = Sunday … 6 = Saturday, or undefined for an invalid date. */
export function weekdayOfIsoDate(iso: string): number | undefined {
	return utcCalendarDate(iso)?.getUTCDay();
}

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTH_LONG = [
	"January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December",
] as const;

/** "Fri 12 Dec" (independent of locale and time zone). Returns the input when it is not a valid date. */
export function formatPollDate(iso: string): string {
	const date = utcCalendarDate(iso);
	if (!date) return iso;
	return `${WEEKDAY_SHORT[date.getUTCDay()]} ${date.getUTCDate()} ${MONTH_SHORT[date.getUTCMonth()]}`;
}

/** "Friday 12 December 2026". */
export function formatPollDateLong(iso: string): string {
	const date = utcCalendarDate(iso);
	if (!date) return iso;
	return `${WEEKDAY_LONG[date.getUTCDay()]} ${date.getUTCDate()} ${MONTH_LONG[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Every date in `month` (1–12) of `year` that falls on one of `weekdays` (0 = Sunday … 6 = Saturday),
 * in order, as `YYYY-MM-DD`. Example: Thursdays and Fridays in December 2026.
 */
export function datesForWeekdays(year: number, month: number, weekdays: readonly number[]): string[] {
	if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return [];
	const wanted = new Set(weekdays.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6));
	const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
	const dates: string[] = [];
	for (let day = 1; day <= days; day++) {
		if (wanted.has(new Date(Date.UTC(year, month - 1, day)).getUTCDay())) dates.push(`${year}-${pad(month)}-${pad(day)}`);
	}
	return dates;
}

/** Today's local calendar date as `YYYY-MM-DD` (uses the runtime's local time zone). */
export function localIsoDate(now: Date): string {
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** True when `iso` is strictly before `todayIso` (both `YYYY-MM-DD`, so string order is date order). */
export function isPastIsoDate(iso: string, todayIso: string): boolean {
	return iso < todayIso;
}

/** "3 days left", "5 hours left", "40 minutes left", "Less than a minute left", or "Deadline passed". */
export function deadlineCountdown(deadlineMs: number, nowMs: number): string {
	const remaining = deadlineMs - nowMs;
	if (remaining <= 0) return "Deadline passed";
	const minutes = Math.floor(remaining / 60_000);
	const hours = Math.floor(minutes / 60);
	const days = Math.floor(hours / 24);
	const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} left`;
	if (days >= 2) return plural(days, "day");
	if (hours >= 1) return plural(hours, "hour");
	if (minutes >= 1) return plural(minutes, "minute");
	return "Less than a minute left";
}

/* ---------- API view model (built by the Worker, rebuilt by the client for optimistic updates) ---------- */

export type DatePollStatus = "open" | "closed";

export interface DatePollState {
	status: DatePollStatus;
	/** Epoch ms after which answers are refused, or null. */
	deadline: number | null;
	/** The locked-in option (set together with status "closed"). */
	chosenOptionId: string | null;
}

export interface DateOptionInput {
	id: string;
	date: string;
	startTime: string | null;
	label: string | null;
}

export interface DatePollMemberAnswers {
	id: string;
	name: string;
	/** optionId → answer, only for options this member has answered. */
	answers: Record<string, DateAnswer>;
	/**
	 * False for an organiser-added guest who isn't on the app yet (they can't reply). Such members are
	 * left out of the view unless they somehow have answers. Omitted means on the app.
	 */
	onApp?: boolean;
}

export interface DatePollOption extends DateOptionInput, Omit<DateOptionRanking, "id"> {
	counts: DateTally;
	/** Member names per answer, in member order. */
	respondents: Record<DateAnswer, string[]>;
}

/** GET /api/parties/:partyId/dates (and every write, which returns the fresh poll). */
export interface DatePollView {
	poll: DatePollState & {
		/** Open and before the deadline. */
		acceptingAnswers: boolean;
	};
	/** In calendar order. */
	options: DatePollOption[];
	/** Option ids best first. */
	ranking: string[];
	/** Joint-best option ids (empty until someone says yes or maybe). */
	bestOptionIds: string[];
	/** Every party member who can reply (on the app, or already answered) with their answers, in join order. */
	members: DatePollMemberAnswers[];
	/** The caller's member id, or null for an organiser browser that has not joined. */
	myMemberId: string | null;
	myAnswers: Record<string, DateAnswer>;
	/** Members who have not answered any option yet. */
	pending: { id: string; name: string }[];
	respondedCount: number;
	memberCount: number;
	maxOptions: number;
}

export function buildDatePollView(input: {
	poll: DatePollState;
	options: readonly DateOptionInput[];
	members: readonly DatePollMemberAnswers[];
	myMemberId: string | null;
	now: number;
}): DatePollView {
	const options = [...input.options].sort((first, second) =>
		first.date.localeCompare(second.date) || (first.startTime ?? "").localeCompare(second.startTime ?? ""));
	const optionIds = new Set(options.map((option) => option.id));
	// Device-less guests can't reply, so they never count as "still waiting" or towards "X of Y replied".
	const members = input.members.filter((member) => member.onApp !== false || Object.keys(member.answers).length > 0).map((member) => ({
		id: member.id,
		name: member.name,
		answers: Object.fromEntries(Object.entries(member.answers)
			.filter(([optionId, answer]) => optionIds.has(optionId) && isDateAnswer(answer))) as Record<string, DateAnswer>,
	}));
	const tallies = tallyAnswers(options.map((option) => option.id), members.map((member) => member.answers));
	const rankings = rankDateOptions(options.map((option) => ({ ...option, counts: tallies.get(option.id)! })), members.length);
	const rankingById = new Map(rankings.map((ranking) => [ranking.id, ranking]));

	const viewOptions = options.map((option): DatePollOption => {
		const respondents: Record<DateAnswer, string[]> = { yes: [], maybe: [], no: [] };
		for (const member of members) {
			const answer = member.answers[option.id];
			if (answer) respondents[answer].push(member.name);
		}
		const ranking = rankingById.get(option.id)!;
		return {
			id: option.id, date: option.date, startTime: option.startTime, label: option.label,
			counts: tallies.get(option.id)!, respondents,
			score: ranking.score, rank: ranking.rank, best: ranking.best, worksForEveryone: ranking.worksForEveryone,
		};
	});
	const pending = members.filter((member) => Object.keys(member.answers).length === 0).map(({ id, name }) => ({ id, name }));
	const me = members.find((member) => member.id === input.myMemberId);
	const chosenOptionId = input.poll.chosenOptionId && optionIds.has(input.poll.chosenOptionId) ? input.poll.chosenOptionId : null;

	return {
		poll: {
			status: input.poll.status,
			deadline: input.poll.deadline,
			chosenOptionId,
			acceptingAnswers: input.poll.status === "open" && (input.poll.deadline === null || input.now <= input.poll.deadline),
		},
		options: viewOptions,
		ranking: rankings.map((ranking) => ranking.id),
		bestOptionIds: rankings.filter((ranking) => ranking.best).map((ranking) => ranking.id),
		members,
		myMemberId: me ? me.id : null,
		myAnswers: me ? { ...me.answers } : {},
		pending,
		respondedCount: members.length - pending.length,
		memberCount: members.length,
		maxOptions: MAX_DATE_OPTIONS,
	};
}
