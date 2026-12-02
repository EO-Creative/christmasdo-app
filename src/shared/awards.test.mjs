import assert from "node:assert/strict";
import { test } from "node:test";
import {
	AWARD_DESCRIPTION_MAX, AWARD_TITLE_MAX, MAX_AWARD_CATEGORIES, STARTER_AWARDS,
	isAwardsPhase, isValidAwardEmoji, joinNames, tallyAwards,
} from "./awards.ts";

const toObject = (map) => Object.fromEntries(map);

test("tallies a single clear winner per category", () => {
	const tallies = tallyAwards(["jumper", "tea"], [
		{ categoryId: "jumper", nomineeId: "alex" },
		{ categoryId: "jumper", nomineeId: "alex" },
		{ categoryId: "jumper", nomineeId: "sam" },
		{ categoryId: "tea", nomineeId: "sam" },
	], ["alex", "sam", "jo"]);
	assert.deepEqual(toObject(tallies), {
		jumper: { winners: [{ nomineeId: "alex", votes: 2 }], totalVotes: 3 },
		tea: { winners: [{ nomineeId: "sam", votes: 1 }], totalVotes: 1 },
	});
});

test("ties produce joint winners in member order", () => {
	const tallies = tallyAwards(["c"], [
		{ categoryId: "c", nomineeId: "jo" },
		{ categoryId: "c", nomineeId: "alex" },
		{ categoryId: "c", nomineeId: "sam" },
		{ categoryId: "c", nomineeId: "jo" },
		{ categoryId: "c", nomineeId: "alex" },
	], ["alex", "sam", "jo"]);
	assert.deepEqual(tallies.get("c"), {
		winners: [{ nomineeId: "alex", votes: 2 }, { nomineeId: "jo", votes: 2 }],
		totalVotes: 5,
	});
});

test("categories without votes have no winners", () => {
	assert.deepEqual(tallyAwards(["empty"], [], ["alex"]).get("empty"), { winners: [], totalVotes: 0 });
	assert.equal(tallyAwards([], [], []).size, 0);
});

test("ignores votes for deleted members and unknown categories", () => {
	const tallies = tallyAwards(["c"], [
		{ categoryId: "c", nomineeId: "gone" },
		{ categoryId: "c", nomineeId: "gone" },
		{ categoryId: "c", nomineeId: "sam" },
		{ categoryId: "other", nomineeId: "sam" },
	], ["sam"]);
	assert.deepEqual(toObject(tallies), { c: { winners: [{ nomineeId: "sam", votes: 1 }], totalVotes: 1 } });

	const onlyDeleted = tallyAwards(["c"], [{ categoryId: "c", nomineeId: "gone" }], ["sam"]);
	assert.deepEqual(onlyDeleted.get("c"), { winners: [], totalVotes: 0 });
});

test("phase and emoji validation", () => {
	for (const phase of ["setup", "voting", "revealed"]) assert.ok(isAwardsPhase(phase));
	for (const phase of ["", "Setup", "done", null, 1]) assert.equal(isAwardsPhase(phase), false);

	for (const emoji of ["🏆", "🎄", "👩‍💻", "❤️", "🇬🇧", "🧑🏽‍🎄"]) assert.ok(isValidAwardEmoji(emoji), emoji);
	for (const emoji of ["", "a", "🏆a", "1", "🏆 🎄", "\u0007", " ", "🎄".repeat(9), 5, null]) {
		assert.equal(isValidAwardEmoji(emoji), false, String(emoji));
	}
});

test("starter pack fits the limits and has unique titles", () => {
	assert.ok(STARTER_AWARDS.length >= 10 && STARTER_AWARDS.length <= MAX_AWARD_CATEGORIES);
	const titles = new Set(STARTER_AWARDS.map((award) => award.title.toLowerCase()));
	assert.equal(titles.size, STARTER_AWARDS.length);
	for (const award of STARTER_AWARDS) {
		assert.ok(award.title.length <= AWARD_TITLE_MAX, award.title);
		assert.ok(award.description.length <= AWARD_DESCRIPTION_MAX, award.title);
		assert.ok(isValidAwardEmoji(award.emoji), award.title);
	}
});

test("joins names for joint winners", () => {
	assert.equal(joinNames([]), "");
	assert.equal(joinNames(["Alex"]), "Alex");
	assert.equal(joinNames(["Alex", "Sam"]), "Alex and Sam");
	assert.equal(joinNames(["Alex", "Sam", "Jo"]), "Alex, Sam and Jo");
});
