import assert from "node:assert/strict";
import { test } from "node:test";
import app from "./index.ts";
import { injectHeadTagsString } from "./lib/invite-html.ts";
import { signedInHeaders } from "./test-support/auth.mjs";
import { createTestD1 } from "./test-support/sqlite-d1.mjs";

const organiserBrowser = "11111111-1111-4111-8111-111111111111";
const missingParty = "44444444-4444-4444-8444-444444444444";

const indexHtml = `<!doctype html>
<html lang="en-GB">
	<head>
		<meta charset="UTF-8" />
		<meta name="description" content="Default description" />
		<meta property="og:title" content="Default title" />
		<meta property="og:description" content="Default og description" />
		<meta property="og:url" content="https://christmasdo.app/" />
		<meta property="og:image" content="https://christmasdo.app/og-default.jpg" />
		<meta name="twitter:card" content="summary_large_image" />
		<link rel="manifest" href="/manifest.webmanifest" />
		<title>Christmas Do — plan your office Christmas party</title>
	</head>
	<body><div id="root"></div></body>
</html>`;

/** A fake `ASSETS` binding that records requests and always serves index.html. */
function fakeAssets() {
	const requests = [];
	return {
		requests,
		async fetch(input) {
			const request = input instanceof Request ? input : new Request(input);
			requests.push(request.url);
			return new Response(indexHtml, { headers: { "Content-Type": "text/html; charset=utf-8", ETag: '"abc"' } });
		},
	};
}

async function createParty(DB, body) {
	const response = await app.request("/api/parties", {
		method: "POST",
		headers: { "Content-Type": "application/json", "X-Browser-Id": organiserBrowser, ...(await signedInHeaders(DB)) },
		body: JSON.stringify({ organiserName: "Olivia", ...body }),
	}, { DB });
	assert.equal(response.status, 201);
	return (await response.json()).party;
}

const countOf = (html, pattern) => (html.match(pattern) ?? []).length;

test("party pages carry party-specific, escaped link-preview tags", async () => {
	const DB = createTestD1();
	const ASSETS = fakeAssets();
	const party = await createParty(DB, {
		name: `Fish & Chips "Do" <b>`,
		eventDate: "2025-12-12",
		startTime: "19:00",
		areaLabel: "Manchester",
		notes: "Top secret organiser note",
	});

	for (const path of [`/p/${party.id}`, `/p/${party.id}/invite`, `/p/${party.id}/venues/extra`]) {
		const response = await app.request(`https://christmasdo.app${path}`, {}, { DB, ASSETS });
		assert.equal(response.status, 200, path);
		assert.match(response.headers.get("Content-Type"), /^text\/html/);
		assert.equal(response.headers.get("Cache-Control"), "no-cache");
		assert.equal(response.headers.get("ETag"), null);
		const html = await response.text();
		assert.match(html, /<meta property="og:title" content="You&#39;re invited: Fish &amp; Chips &quot;Do&quot; &lt;b&gt;" \/>/);
		assert.match(html, /<meta property="og:description" content="Fri 12 Dec · Manchester · Plan, vote and RSVP on Christmas Do" \/>/);
		assert.match(html, new RegExp(`<meta property="og:url" content="https://christmasdo.app/p/${party.id}" />`));
		assert.match(html, /<meta property="og:image" content="https:\/\/christmasdo.app\/og-default.jpg" \/>/);
		assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
		assert.match(html, /<title>You’re invited: Fish &amp; Chips &quot;Do&quot; &lt;b&gt; · Christmas Do<\/title>/);
		// Defaults are replaced, not duplicated; the rest of the document is untouched.
		assert.equal(countOf(html, /<title>/g), 1);
		assert.equal(countOf(html, /property="og:title"/g), 1);
		assert.equal(countOf(html, /name="twitter:card"/g), 1);
		assert.equal(countOf(html, /name="description"/g), 1);
		assert.doesNotMatch(html, /Default/);
		assert.match(html, /<link rel="manifest" href="\/manifest.webmanifest" \/>/);
		assert.match(html, /<div id="root"><\/div>/);
		assert.ok(html.indexOf("og:title") < html.indexOf("</head>"));
		// Never leak notes or admin data.
		assert.doesNotMatch(html, /Top secret|admin/i);
	}
	assert.ok(ASSETS.requests.every((url) => url === "https://christmasdo.app/"));
});

test("og:url follows the request origin and missing details are left out", async () => {
	const DB = createTestD1();
	const party = await createParty(DB, { name: "Simple Do" });
	const response = await app.request(`http://localhost:5173/p/${party.id}`, {}, { DB, ASSETS: fakeAssets() });
	const html = await response.text();
	assert.match(html, new RegExp(`og:url" content="http://localhost:5173/p/${party.id}"`));
	assert.match(html, /og:description" content="Plan, vote and RSVP on Christmas Do"/);
});

test("unknown, malformed or unconfigured parties get the plain index.html", async () => {
	const DB = createTestD1();
	for (const path of [`/p/${missingParty}`, "/p/not-a-uuid", "/p/not-a-uuid/venues", "/p/"]) {
		const response = await app.request(`https://christmasdo.app${path}`, {}, { DB, ASSETS: fakeAssets() });
		assert.equal(response.status, 200, path);
		assert.equal(await response.text(), indexHtml, path);
	}
	const party = await createParty(DB, { name: "No DB Do" });
	const withoutDb = await app.request(`https://christmasdo.app/p/${party.id}`, {}, { ASSETS: fakeAssets() });
	assert.equal(await withoutDb.text(), indexHtml);

	const withoutAssets = await app.request(`https://christmasdo.app/p/${party.id}`, {}, { DB });
	assert.equal(withoutAssets.status, 503);
});

test("a failing database still serves the app", async () => {
	const DB = { prepare() { throw new Error("D1 is down"); } };
	const originalError = console.error;
	console.error = () => {};
	try {
		const response = await app.request(`https://christmasdo.app/p/${missingParty}`, {}, { DB, ASSETS: fakeAssets() });
		assert.equal(response.status, 200);
		assert.equal(await response.text(), indexHtml);
	} finally {
		console.error = originalError;
	}
});

test("a failing ASSETS binding returns a plain-text 503, not JSON", async () => {
	const ASSETS = { async fetch() { throw new Error("assets down"); } };
	const originalError = console.error;
	console.error = () => {};
	try {
		const response = await app.request(`https://christmasdo.app/p/${missingParty}`, {}, { DB: createTestD1(), ASSETS });
		assert.equal(response.status, 503);
		assert.match(response.headers.get("Content-Type"), /^text\/plain/);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
		assert.match(await response.text(), /briefly unavailable/);
	} finally {
		console.error = originalError;
	}
});

test("HEAD requests work and other methods are not handled by the preview route", async () => {
	const DB = createTestD1();
	const party = await createParty(DB, { name: "Head Do" });
	const head = await app.request(`https://christmasdo.app/p/${party.id}`, { method: "HEAD" }, { DB, ASSETS: fakeAssets() });
	assert.equal(head.status, 200);
	const post = await app.request(`https://christmasdo.app/p/${party.id}`, { method: "POST" }, { DB, ASSETS: fakeAssets() });
	assert.equal(post.status, 404);
});

test("injectHeadTagsString replaces managed tags and keeps everything else", () => {
	const html = injectHeadTagsString(indexHtml, '<title>New</title>\n<meta property="og:title" content="New" />');
	assert.equal(countOf(html, /<title>/g), 1);
	assert.match(html, /<title>New<\/title>/);
	assert.match(html, /<meta charset="UTF-8" \/>/);
	assert.doesNotMatch(html, /og:description|og:image|twitter:card|Default/);
	assert.equal(injectHeadTagsString("<p>No head</p>", "<title>x</title>"), "<p>No head</p>");
});
