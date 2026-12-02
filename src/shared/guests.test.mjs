import assert from "node:assert/strict";
import { test } from "node:test";
import {
	csvCell, isDietaryTag, isRsvpStatus, normaliseDietary, parseDietary, serialiseDietary, summariseGuests, toCsv,
} from "./guests.ts";

test("validates RSVP statuses and dietary tags", () => {
	for (const status of ["pending", "yes", "maybe", "no"]) assert.ok(isRsvpStatus(status));
	for (const bad of ["YES", "", null, 1, "attending"]) assert.equal(isRsvpStatus(bad), false);
	assert.ok(isDietaryTag("gluten_free"));
	assert.equal(isDietaryTag("gluten-free"), false);
	assert.equal(isDietaryTag("__proto__"), false);
});

test("dietary tags are de-duplicated, ordered and round-trip through the column", () => {
	assert.deepEqual(normaliseDietary(["vegan", "vegetarian", "vegan"]), ["vegetarian", "vegan"]);
	assert.equal(serialiseDietary(["nut_allergy", "vegan"]), "vegan,nut_allergy");
	assert.equal(serialiseDietary([]), null);
	assert.deepEqual(parseDietary("vegan,nut_allergy"), ["vegan", "nut_allergy"]);
	assert.deepEqual(parseDietary("bogus,halal,,"), ["halal"]);
	assert.deepEqual(parseDietary(null), []);
	assert.deepEqual(parseDietary(""), []);
});

test("summarises counts, headcount (yes + their plus-ones) and dietary needs of non-declined guests", () => {
	const summary = summariseGuests([
		{ rsvp: "yes", plusOnes: 2, dietary: ["vegan"] },
		{ rsvp: "yes", plusOnes: 0, dietary: ["vegan", "nut_allergy"] },
		{ rsvp: "maybe", plusOnes: 3, dietary: ["halal"] },
		{ rsvp: "no", plusOnes: 1, dietary: ["kosher"] },
		{ rsvp: "pending", plusOnes: 0, dietary: [] },
	]);
	assert.deepEqual(summary.counts, { pending: 1, yes: 2, maybe: 1, no: 1 });
	assert.equal(summary.plusOnes, 2);
	assert.equal(summary.headcount, 4);
	assert.equal(summary.total, 5);
	assert.deepEqual(summary.dietary, { vegan: 2, nut_allergy: 1, halal: 1 });
	assert.deepEqual(summariseGuests([]), { counts: { pending: 0, yes: 0, maybe: 0, no: 0 }, plusOnes: 0, headcount: 0, total: 0, dietary: {} });
});

test("CSV cells are escaped and protected against formula injection", () => {
	assert.equal(csvCell("Sam"), "Sam");
	assert.equal(csvCell(null), "");
	assert.equal(csvCell(undefined), "");
	assert.equal(csvCell(3), "3");
	assert.equal(csvCell("Smith, Jo"), "\"Smith, Jo\"");
	assert.equal(csvCell("Say \"hi\""), "\"Say \"\"hi\"\"\"");
	assert.equal(csvCell("line\nbreak"), "\"line\nbreak\"");
	assert.equal(csvCell("=HYPERLINK(\"http://x\")"), "\"'=HYPERLINK(\"\"http://x\"\")\"");
	assert.equal(csvCell("+44 7700"), "'+44 7700");
	assert.equal(csvCell("-1"), "'-1");
	assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
	assert.equal(csvCell("\tcmd"), "'\tcmd");
	assert.equal(csvCell("a=b"), "a=b");
	assert.equal(toCsv([["a", "b"], ["c,d", 1]]), "a,b\r\n\"c,d\",1\r\n");
});
