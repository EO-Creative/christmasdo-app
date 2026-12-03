import assert from "node:assert/strict";
import { test } from "node:test";
import { isSearchIntent, parseSearchIntent } from "../../shared/search-intent.ts";
import { addCategory, addKeyword, removeCategory, removeKeyword, removeReference, removeSocialGames } from "./intent-edits.ts";

test("chip edits keep the intent valid and add the venue type a new category needs", () => {
	let intent = parseSearchIntent("Italian food");
	intent = addCategory(intent, "catering.taproom");
	assert.deepEqual(intent.types, ["food", "drinks"]);
	assert.deepEqual(intent.drinkCategories, ["catering.taproom"]);
	intent = addKeyword(addKeyword(intent, "rooftop"), "made_up");
	assert.deepEqual(intent.keywords, ["rooftop"]);
	intent = removeKeyword(removeCategory(intent, "catering.restaurant.italian"), "rooftop");
	assert.deepEqual(intent.cuisineCategories, []);
	assert.equal(intent.keywords, undefined);
	assert.equal(isSearchIntent(intent), true);
	assert.equal(addCategory(intent, "not.real"), intent);
});

test("removing an example venue removes what only it contributed", () => {
	const intent = parseSearchIntent("Somewhere like Dishoom or Flight Club, with cocktails");
	assert.deepEqual(intent.referenceVenues.map(({ name }) => name), ["Dishoom", "Flight Club"]);
	const withoutFlightClub = removeReference(intent, "Flight Club");
	assert.deepEqual(withoutFlightClub.referenceVenues.map(({ name }) => name), ["Dishoom"]);
	assert.equal(withoutFlightClub.socialGames, false);
	assert.ok(!withoutFlightClub.keywords.includes("darts"));
	assert.ok(withoutFlightClub.keywords.includes("cocktails"), "still wanted by Dishoom");
	const neither = removeReference(withoutFlightClub, "Dishoom");
	assert.equal(neither.referenceVenues, undefined);
	assert.deepEqual(neither.cuisineCategories, []);
	assert.ok(!neither.limitations.some((item) => /OpenStreetMap/.test(item)));
	assert.equal(isSearchIntent(neither), true);
	assert.equal(removeSocialGames(intent).socialGames, false);
});

test("removing an example venue keeps what the description asks for in its own words", () => {
	const prompt = "Somewhere like Flight Club with darts, bowling and cocktails";
	const kept = removeReference(parseSearchIntent(prompt), "Flight Club", prompt);
	assert.equal(kept.socialGames, true, "darts were asked for directly");
	assert.ok(kept.activityCategories.includes("entertainment.bowling_alley"));
	assert.ok(kept.keywords.includes("darts") && kept.keywords.includes("cocktails"));

	const onlyReference = "Somewhere like Flight Club";
	const cleared = removeReference(parseSearchIntent(onlyReference), "Flight Club", onlyReference);
	assert.equal(cleared.socialGames, false);
	assert.deepEqual(cleared.activityCategories, [], "the social-game fallback activities go with it");
	assert.equal(cleared.keywords, undefined);
	assert.equal(isSearchIntent(cleared), true);

	const bowling = "Darts and bowling";
	const off = removeSocialGames(parseSearchIntent(bowling), bowling);
	assert.deepEqual(off.activityCategories, ["entertainment.bowling_alley"]);
});
