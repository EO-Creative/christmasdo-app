import assert from "node:assert/strict";
import { test } from "node:test";
import { descriptionSourceLabel, formatCapacity, parsePoundsToPence, penceToPoundsInput, safeExternalUrl } from "./venue-details-utils.ts";

test("pounds input becomes integer pence within the report bounds", () => {
	assert.deepEqual(parsePoundsToPence("35"), { pence: 3500 });
	assert.deepEqual(parsePoundsToPence(" £32.5 "), { pence: 3250 });
	assert.deepEqual(parsePoundsToPence("1,000"), { pence: 100000 });
	assert.deepEqual(parsePoundsToPence("1"), { pence: 100 });
	assert.ok("error" in parsePoundsToPence(""));
	assert.ok("error" in parsePoundsToPence("0.99"));
	assert.ok("error" in parsePoundsToPence("1000.01"));
	assert.ok("error" in parsePoundsToPence("12.345"));
	assert.ok("error" in parsePoundsToPence("-5"));
	assert.ok("error" in parsePoundsToPence("1e3"));
	assert.ok("error" in parsePoundsToPence("abc"));
});

test("pence round-trip to an editable pounds string", () => {
	assert.equal(penceToPoundsInput(4000), "40");
	assert.equal(penceToPoundsInput(3250), "32.50");
	assert.equal(penceToPoundsInput(3205), "32.05");
});

test("only http(s) URLs are linked", () => {
	assert.equal(safeExternalUrl("https://en.wikipedia.org/wiki/X"), "https://en.wikipedia.org/wiki/X");
	assert.equal(safeExternalUrl("javascript:alert(1)"), undefined);
	assert.equal(safeExternalUrl("data:text/html,hi"), undefined);
	assert.equal(safeExternalUrl("not a url"), undefined);
	assert.equal(safeExternalUrl(42), undefined);
});

test("capacity and description labels", () => {
	assert.equal(formatCapacity({ seated: 80, standing: 150 }), "80 seated · 150 standing");
	assert.equal(formatCapacity({ total: 120 }), "Up to 120 people");
	assert.equal(formatCapacity({ total: 0 }), "");
	assert.equal(formatCapacity(undefined), "");
	assert.equal(descriptionSourceLabel("wikipedia"), "From Wikipedia");
	assert.equal(descriptionSourceLabel("ai"), "AI summary");
});
