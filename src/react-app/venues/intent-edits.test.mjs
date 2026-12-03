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
