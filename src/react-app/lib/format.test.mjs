import assert from "node:assert/strict";
import { test } from "node:test";
import {
	countdownLabel, currencySymbol, daysUntil, formatDateTime, formatLongDate, formatMoney, formatShortDate, formatTimestamp, initials, parseIsoDate, parseMoneyToPence, penceToInput, toIsoDate,
} from "./format.ts";

test("dates parse as local calendar days and reject impossible dates", () => {
	assert.equal(toIsoDate(parseIsoDate("2026-12-18")), "2026-12-18");
	assert.equal(parseIsoDate("2026-02-30"), undefined);
	assert.equal(parseIsoDate("18/12/2026"), undefined);
});

test("party dates use one fixed format everywhere, independent of locale and time zone", () => {
	assert.equal(formatLongDate("2026-12-11"), "Friday 11 December 2026");
	assert.equal(formatShortDate("2026-12-11"), "Fri 11 Dec");
	assert.equal(formatDateTime("2026-12-11", "19:00"), "Friday 11 December 2026 · 19:00");
	assert.equal(formatDateTime("2026-12-11", null), "Friday 11 December 2026");
	assert.equal(formatLongDate("2027-01-01"), "Friday 1 January 2027");
	assert.equal(formatShortDate("not-a-date"), "not-a-date");
	assert.equal(formatTimestamp(new Date(2026, 11, 1, 9, 5).getTime()), "Tue 1 Dec · 09:05");
});

test("countdown counts calendar days regardless of time of day", () => {
	assert.equal(daysUntil("2026-12-18", new Date(2026, 11, 6, 23, 59)), 12);
	assert.equal(daysUntil("2026-12-18", new Date(2026, 11, 18, 0, 1)), 0);
	assert.equal(daysUntil("2026-12-18", new Date(2026, 11, 20, 12)), -2);
	assert.deepEqual([12, 1, 0, -1, -3].map(countdownLabel), ["12 days to go", "Tomorrow!", "It’s party day!", "Yesterday", "3 days ago"]);
});

test("money parses typed amounts to pence and formats them back", () => {
	assert.equal(parseMoneyToPence(""), null);
	assert.equal(parseMoneyToPence("45"), 4500);
	assert.equal(parseMoneyToPence("45.5"), 4550);
	assert.equal(parseMoneyToPence("£1,200.05"), 120005);
	assert.equal(parseMoneyToPence("-4"), undefined);
	assert.equal(parseMoneyToPence("4.555"), undefined);
	assert.equal(parseMoneyToPence("abc"), undefined);
	// Commas: thousands grouping only when correctly grouped; otherwise a single decimal comma.
	assert.equal(parseMoneyToPence("12,50"), 1250);
	assert.equal(parseMoneyToPence("12,5"), 1250);
	assert.equal(parseMoneyToPence("€ 3,99"), 399);
	assert.equal(parseMoneyToPence("1,234"), 123400);
	assert.equal(parseMoneyToPence("12,345,678"), undefined); // grouped, but over 7 digits
	assert.equal(parseMoneyToPence("1,234,567.89"), 123456789);
	assert.equal(parseMoneyToPence("1,23,456"), undefined);
	assert.equal(parseMoneyToPence("12,500.5"), 1250050);
	assert.equal(parseMoneyToPence("12,50.00"), undefined);
	assert.equal(parseMoneyToPence("1,2,3"), undefined);
	assert.equal(parseMoneyToPence(","), undefined);
	assert.equal(formatMoney(4500), "£45");
	assert.equal(formatMoney(4550), "£45.50");
	assert.equal(penceToInput(4550), "45.50");
	assert.equal(penceToInput(4500), "45");
	assert.equal(penceToInput(null), "");
	assert.equal(currencySymbol("GBP"), "£");
});

test("initials use the first and last name", () => {
	assert.equal(initials("Olivia Mary Smith"), "OS");
	assert.equal(initials("gus"), "G");
	assert.equal(initials("  "), "?");
});
