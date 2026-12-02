import assert from "node:assert/strict";
import { test } from "node:test";
import {
	buildChatMessage,
	buildEmailMessage,
	buildInviteMeta,
	buildMailtoUrl,
	buildWhatsAppUrl,
	cleanInviteText,
	escapeHtml,
	formatInviteLongDate,
	formatInviteShortDate,
	formatInviteTime,
	inviteUrl,
	inviteWhenWhere,
	renderInviteMetaTags,
} from "./invite.ts";

const party = {
	id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
	name: "Acme Christmas Do",
	eventDate: "2025-12-12",
	startTime: "19:00",
	areaLabel: "Manchester",
};

test("dates format with weekday, independent of time zone, and reject impossible dates", () => {
	assert.equal(formatInviteShortDate("2025-12-12"), "Fri 12 Dec");
	assert.equal(formatInviteLongDate("2025-12-12"), "Friday 12 December 2025");
	assert.equal(formatInviteShortDate("2026-12-18"), "Fri 18 Dec");
	assert.equal(formatInviteLongDate("2028-02-29"), "Tuesday 29 February 2028");
	assert.equal(formatInviteShortDate("2026-02-30"), undefined);
	assert.equal(formatInviteShortDate("12/12/2025"), undefined);
	assert.equal(formatInviteShortDate(null), undefined);
});

test("times format as friendly 12-hour clock", () => {
	assert.equal(formatInviteTime("19:00"), "7pm");
	assert.equal(formatInviteTime("19:30"), "7:30pm");
	assert.equal(formatInviteTime("12:00"), "12pm");
	assert.equal(formatInviteTime("00:15"), "12:15am");
	assert.equal(formatInviteTime("09:05"), "9:05am");
	assert.equal(formatInviteTime("24:00"), undefined);
	assert.equal(formatInviteTime(null), undefined);
});

test("escapeHtml escapes every character that could break out of text or attributes", () => {
	assert.equal(escapeHtml(`<script>"Tom" & 'Jerry'</script>`), "&lt;script&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/script&gt;");
	assert.equal(escapeHtml("&amp;"), "&amp;amp;");
});

test("cleanInviteText collapses whitespace and control characters and truncates", () => {
	assert.equal(cleanInviteText("  Line one\n\tLine\u0000two  "), "Line one Line two");
	assert.equal(cleanInviteText("x".repeat(150), 10), `${"x".repeat(9)}…`);
});

test("buildInviteMeta uses only name, date and area", () => {
	const meta = buildInviteMeta({ ...party, notes: "secret", adminToken: "nope" }, "https://example.test");
	assert.equal(meta.ogTitle, "You're invited: Acme Christmas Do");
	assert.equal(meta.description, "Fri 12 Dec · Manchester · Plan, vote and RSVP on Christmas Do");
	assert.equal(meta.url, `https://example.test/p/${party.id}`);
	assert.equal(meta.image, "https://christmasdo.app/og-default.jpg");
	assert.doesNotMatch(JSON.stringify(meta), /secret|nope/);
});

test("buildInviteMeta copes with missing date and area", () => {
	const meta = buildInviteMeta({ ...party, eventDate: null, areaLabel: null, startTime: null });
	assert.equal(meta.description, "Plan, vote and RSVP on Christmas Do");
	assert.equal(meta.url, `https://christmasdo.app/p/${party.id}`);
	const onlyArea = buildInviteMeta({ ...party, eventDate: null });
	assert.equal(onlyArea.description, "Manchester · Plan, vote and RSVP on Christmas Do");
});

test("renderInviteMetaTags escapes quotes, angle brackets and ampersands in party names", () => {
	const tags = renderInviteMetaTags(buildInviteMeta({ ...party, name: `"Fish & Chips" <script>alert('x')</script>`, areaLabel: `Leeds "LS1" & <b>` }));
	assert.doesNotMatch(tags, /<script>|<b>|"Fish/);
	assert.match(tags, /<meta property="og:title" content="You&#39;re invited: &quot;Fish &amp; Chips&quot; &lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;" \/>/);
	assert.match(tags, /<title>You’re invited: &quot;Fish &amp; Chips&quot;/);
	assert.match(tags, /content="Fri 12 Dec · Leeds &quot;LS1&quot; &amp; &lt;b&gt; · Plan/);
	for (const key of ["og:description", "og:url", "og:image", "og:type"]) assert.match(tags, new RegExp(`property="${key}"`));
	assert.match(tags, /<meta name="twitter:card" content="summary_large_image" \/>/);
	// Every tag is well formed: quotes inside content attributes are always escaped.
	for (const line of tags.split("\n")) {
		if (line.includes("<meta")) assert.match(line.trim(), /^<meta (?:name|property)="[\w:]+" content="[^"<>]*" \/>$/);
	}
});

test("inviteUrl and inviteWhenWhere", () => {
	assert.equal(inviteUrl("abc", "http://localhost:5173/"), "http://localhost:5173/p/abc");
	assert.equal(inviteWhenWhere(party), "Fri 12 Dec · 7pm · Manchester");
	assert.equal(inviteWhenWhere({ eventDate: null, startTime: null, areaLabel: null }), "");
});

test("chat and email templates include details, the link and the note only when given", () => {
	const url = inviteUrl(party.id);
	const chat = buildChatMessage({ party, url });
	assert.match(chat, /You're invited: Acme Christmas Do/);
	assert.match(chat, /Friday 12 December 2025, from 7pm/);
	assert.match(chat, /📍 Manchester/);
	assert.ok(chat.endsWith(url));
	assert.doesNotMatch(chat, /Secret Santa/);
	assert.match(buildChatMessage({ party, url, note: "Secret Santa £10" }), /Secret Santa £10/);

	const email = buildEmailMessage({ party: { ...party, eventDate: null, areaLabel: null }, url });
	assert.equal(email.subject, "You're invited: Acme Christmas Do");
	assert.match(email.body, /Date to be decided/);
	assert.match(email.body, /Area to be decided/);
});

test("email notes are capped so mailto links stay short", () => {
	const email = buildEmailMessage({ party, url: inviteUrl(party.id), note: "Mince pies! ".repeat(200) });
	assert.ok(email.body.includes("…"));
	const length = buildMailtoUrl(email).length;
	assert.ok(length < 2000, `mailto length ${length}`);
});

test("mailto and WhatsApp URLs are fully encoded", () => {
	const mailto = buildMailtoUrl({ subject: "Drinks & dinner? 50% off", body: "Line 1\nLine 2 #tag" });
	assert.equal(mailto, "mailto:?subject=Drinks%20%26%20dinner%3F%2050%25%20off&body=Line%201%0D%0ALine%202%20%23tag");
	const url = new URL(mailto);
	assert.equal(url.searchParams.get("subject"), "Drinks & dinner? 50% off");
	assert.equal(buildWhatsAppUrl("Hi & bye"), "https://wa.me/?text=Hi%20%26%20bye");
});
