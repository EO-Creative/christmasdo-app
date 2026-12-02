import assert from "node:assert/strict";
import { test } from "node:test";
import { buildInviteSvg, inviteFilename, wrapText } from "./invite-image.ts";
import { createQrMatrix, QR_QUIET_ZONE } from "./qr.ts";

test("createQrMatrix encodes a URL as a square module path", () => {
	const matrix = createQrMatrix("https://christmasdo.app/p/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
	assert.ok(matrix.size >= 21 && (matrix.size - 17) % 4 === 0, `unexpected size ${matrix.size}`);
	assert.match(matrix.path, /^(M\d+ \d+h\d+v1h-\d+z)+$/);
	// The three finder patterns: the top-left corner starts with a 7-module dark run.
	assert.ok(matrix.path.startsWith("M0 0h7v1h-7z"));
	assert.equal(QR_QUIET_ZONE, 4);
	// Non-ASCII text is encoded as UTF-8 without throwing.
	assert.ok(createQrMatrix("Café ☃").size >= 21);
});

test("wrapText wraps by words, hard-splits long words and ellipsises overflow", () => {
	assert.deepEqual(wrapText("Acme Christmas Do", 18, 3), ["Acme Christmas Do"]);
	assert.deepEqual(wrapText("The Big Acme Christmas Party", 12, 3), ["The Big Acme", "Christmas", "Party"]);
	assert.deepEqual(wrapText("one two three four five six", 9, 2), ["one two", "three…"]);
	assert.deepEqual(wrapText("Supercalifragilistic", 8, 3), ["Supercal", "ifragili", "stic"]);
	assert.deepEqual(wrapText("   ", 10, 2), []);
});

test("buildInviteSvg escapes text and includes the details and QR code", () => {
	const qr = createQrMatrix("https://christmasdo.app/p/x");
	const svg = buildInviteSvg({
		name: `Fish & Chips <script>"Do"`,
		dateLine: "Friday 12 December 2025",
		timeLine: "From 7pm",
		areaLine: "Manchester",
		note: "Bring a <b>£10</b> Secret Santa gift",
		host: "christmasdo.app",
		qr,
	});
	assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="1080" height="1350"/);
	assert.doesNotMatch(svg, /<script>|<b>/);
	assert.match(svg, />Fish &amp; Chips</);
	assert.match(svg, />&lt;script&gt;&quot;Do&quot;</);
	assert.match(svg, /Friday 12 December 2025/);
	assert.match(svg, /From 7pm · Manchester/);
	assert.match(svg, /Bring a &lt;b&gt;£10&lt;\/b&gt;/);
	assert.match(svg, /Scan to join · christmasdo.app/);
	assert.ok(svg.includes(qr.path));

	const minimal = buildInviteSvg({ name: "Do", dateLine: "Date to be decided", host: "christmasdo.app", qr });
	assert.doesNotMatch(minimal, /font-style="italic"/);
});

test("inviteFilename makes a safe slug", () => {
	assert.equal(inviteFilename("Acme Christmas Do!"), "acme-christmas-do-invite.png");
	assert.equal(inviteFilename("Café Noël 2026"), "cafe-noel-2026-invite.png");
	assert.equal(inviteFilename("🎄🎄"), "christmas-do-invite.png");
});
