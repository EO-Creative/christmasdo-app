import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildDatePollView, compareDateOptions, datesForWeekdays, deadlineCountdown, formatPollDate, formatPollDateLong,
	isDateAnswer, isPastIsoDate, localIsoDate, nextDateAnswer, rankDateOptions, scoreDateOption, tallyAnswers, weekdayOfIsoDate,
} from "./date-poll.ts";

const option = (id, date, counts, startTime = null) => ({ id, date, startTime, counts: { yes: 0, maybe: 0, no: 0, ...counts } });

test("scores yes as 2 and maybe as 1", () => {
	assert.equal(scoreDateOption({ yes: 3, maybe: 2, no: 9 }), 8);
	assert.equal(scoreDateOption({ yes: 0, maybe: 0, no: 0 }), 0);
});

test("ranks by score, then fewer no answers, then earlier date and time", () => {
	const ranked = rankDateOptions([
		option("late-high", "2026-12-19", { yes: 3 }),
		option("early-high", "2026-12-11", { yes: 2, maybe: 2 }),
		option("more-no", "2026-12-04", { yes: 3, no: 2 }),
		option("low", "2026-12-01", { maybe: 1 }),
		option("evening", "2026-12-11", { yes: 2, maybe: 2 }, "19:00"),
	], 5);
	assert.deepEqual(ranked.map((entry) => entry.id), ["early-high", "evening", "late-high", "more-no", "low"]);
	assert.deepEqual(ranked.map((entry) => entry.rank), [1, 1, 1, 4, 5]);
	assert.deepEqual(ranked.map((entry) => entry.best), [true, true, true, false, false]);
	assert.deepEqual(ranked.map((entry) => entry.score), [6, 6, 6, 6, 1]);
});

test("nobody is best until someone answers yes or maybe", () => {
	const ranked = rankDateOptions([option("a", "2026-12-10", { no: 2 }), option("b", "2026-12-11", {})], 2);
	assert.deepEqual(ranked.map((entry) => [entry.id, entry.best, entry.rank]), [["b", false, 1], ["a", false, 2]]);
	assert.deepEqual(rankDateOptions([], 3), []);
});

test("works for everyone needs a yes or maybe from every member and no 'no'", () => {
	const [all, partial, withNo, empty] = [
		option("all", "2026-12-10", { yes: 2, maybe: 1 }),
		option("partial", "2026-12-11", { yes: 2 }),
		option("withNo", "2026-12-12", { yes: 3, no: 1 }),
		option("empty", "2026-12-13", {}),
	];
	const byId = Object.fromEntries(rankDateOptions([all, partial, withNo, empty], 3).map((entry) => [entry.id, entry]));
	assert.equal(byId.all.worksForEveryone, true);
	assert.equal(byId.partial.worksForEveryone, false);
	assert.equal(byId.withNo.worksForEveryone, false);
	assert.equal(rankDateOptions([empty], 0)[0].worksForEveryone, false, "no members → never true");
});

test("compareDateOptions treats a missing start time as earliest", () => {
	assert.ok(compareDateOptions(option("a", "2026-12-10", {}), option("b", "2026-12-10", {}, "12:00")) < 0);
});

test("tallies answers per option and ignores unknown options and values", () => {
	const tallies = tallyAnswers(["a", "b"], [{ a: "yes", b: "no" }, { a: "maybe", z: "yes" }, { b: "nope" }]);
	assert.deepEqual(tallies.get("a"), { yes: 1, maybe: 1, no: 0 });
	assert.deepEqual(tallies.get("b"), { yes: 0, maybe: 0, no: 1 });
	assert.equal(tallies.has("z"), false);
});

test("the toggle cycles unanswered → yes → maybe → no → unanswered", () => {
	assert.equal(nextDateAnswer(undefined), "yes");
	assert.equal(nextDateAnswer("yes"), "maybe");
	assert.equal(nextDateAnswer("maybe"), "no");
	assert.equal(nextDateAnswer("no"), undefined);
	assert.equal(isDateAnswer("maybe"), true);
	assert.equal(isDateAnswer("Yes"), false);
	assert.equal(isDateAnswer(null), false);
});

test("formats dates without time zone drift", () => {
	assert.equal(formatPollDate("2026-12-11"), "Fri 11 Dec");
	assert.equal(formatPollDate("2026-12-01"), "Tue 1 Dec");
	assert.equal(formatPollDate("2027-01-01"), "Fri 1 Jan");
	assert.equal(formatPollDateLong("2026-12-24"), "Thursday 24 December 2026");
	assert.equal(formatPollDate("2026-02-30"), "2026-02-30");
	assert.equal(formatPollDate("nonsense"), "nonsense");
	assert.equal(weekdayOfIsoDate("2026-12-25"), 5);
	assert.equal(weekdayOfIsoDate("2026-13-01"), undefined);
});

test("generates every chosen weekday in a month", () => {
	assert.deepEqual(datesForWeekdays(2026, 12, [4, 5]), [
		"2026-12-03", "2026-12-04", "2026-12-10", "2026-12-11", "2026-12-17", "2026-12-18", "2026-12-24", "2026-12-25", "2026-12-31",
	]);
	assert.deepEqual(datesForWeekdays(2028, 2, [2]), ["2028-02-01", "2028-02-08", "2028-02-15", "2028-02-22", "2028-02-29"]);
	assert.equal(datesForWeekdays(2026, 12, [0, 1, 2, 3, 4, 5, 6]).length, 31);
	assert.deepEqual(datesForWeekdays(2026, 12, []), []);
	assert.deepEqual(datesForWeekdays(2026, 13, [1]), []);
	assert.deepEqual(datesForWeekdays(2026, 12, [7, -1, 1.5]), []);
});

test("local dates, past checks and deadline countdowns", () => {
	assert.equal(localIsoDate(new Date(2026, 11, 2, 23, 59)), "2026-12-02");
	assert.equal(localIsoDate(new Date(2026, 0, 9, 0, 1)), "2026-01-09");
	assert.equal(isPastIsoDate("2026-12-01", "2026-12-02"), true);
	assert.equal(isPastIsoDate("2026-12-02", "2026-12-02"), false);
	const now = Date.UTC(2026, 11, 2, 12);
	assert.equal(deadlineCountdown(now - 1, now), "Deadline passed");
	assert.equal(deadlineCountdown(now + 30_000, now), "Less than a minute left");
	assert.equal(deadlineCountdown(now + 60_000, now), "1 minute left");
	assert.equal(deadlineCountdown(now + 5 * 3_600_000 + 10, now), "5 hours left");
	assert.equal(deadlineCountdown(now + 30 * 3_600_000, now), "30 hours left");
	assert.equal(deadlineCountdown(now + 3 * 86_400_000, now), "3 days left");
});

test("builds the poll view with tallies, names, ranking, pending members and my answers", () => {
	const view = buildDatePollView({
		poll: { status: "open", deadline: 2_000, chosenOptionId: "gone" },
		options: [
			{ id: "o2", date: "2026-12-18", startTime: null, label: null },
			{ id: "o1", date: "2026-12-11", startTime: "19:00", label: "After work" },
		],
		members: [
			{ id: "m1", name: "Olivia", answers: { o1: "yes", o2: "maybe", deleted: "yes" } },
			{ id: "m2", name: "Sam", answers: { o1: "yes", o2: "no" } },
			{ id: "m3", name: "Priya", answers: {} },
		],
		myMemberId: "m2",
		now: 1_000,
	});
	assert.deepEqual(view.options.map((entry) => entry.id), ["o1", "o2"], "calendar order");
	assert.deepEqual(view.ranking, ["o1", "o2"]);
	assert.deepEqual(view.bestOptionIds, ["o1"]);
	assert.deepEqual(view.options[0].counts, { yes: 2, maybe: 0, no: 0 });
	assert.deepEqual(view.options[1].respondents, { yes: [], maybe: ["Olivia"], no: ["Sam"] });
	assert.equal(view.options[0].worksForEveryone, false, "Priya has not answered");
	assert.deepEqual(view.myAnswers, { o1: "yes", o2: "no" });
	assert.deepEqual(view.members[0].answers, { o1: "yes", o2: "maybe" }, "answers to removed options are dropped");
	assert.deepEqual(view.pending, [{ id: "m3", name: "Priya" }]);
	assert.equal(view.respondedCount, 2);
	assert.equal(view.memberCount, 3);
	assert.equal(view.poll.chosenOptionId, null, "a chosen option that no longer exists is ignored");
	assert.equal(view.poll.acceptingAnswers, true);
	assert.equal(buildDatePollView({ ...viewInput(), now: 3_000 }).poll.acceptingAnswers, false, "after the deadline");
	assert.equal(buildDatePollView({ ...viewInput(), poll: { status: "closed", deadline: null, chosenOptionId: null } }).poll.acceptingAnswers, false);
	assert.equal(buildDatePollView({ ...viewInput(), myMemberId: null }).myMemberId, null);
});

function viewInput() {
	return {
		poll: { status: "open", deadline: 2_000, chosenOptionId: null },
		options: [{ id: "o1", date: "2026-12-11", startTime: null, label: null }],
		members: [{ id: "m1", name: "Olivia", answers: { o1: "yes" } }],
		myMemberId: "m1",
		now: 1_000,
	};
}
