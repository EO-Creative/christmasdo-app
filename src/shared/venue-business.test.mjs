import assert from "node:assert/strict";
import { test } from "node:test";
import { emailMatchesWebsite, registrableDomain, websiteRegistrableDomain } from "./venue-domain.ts";
import { formatPricePerHead, profileCapacity, stripProfileFields } from "./venue-profile.ts";
import { isVenueSourceKey, venueSourceKey } from "./venue-key.ts";

test("source keys come from the OSM element, else the Geoapify place id", () => {
	assert.equal(venueSourceKey("abc", { osm_type: "n", osm_id: 123 }), "osm:node/123");
	assert.equal(venueSourceKey("abc", { osm_type: "w", osm_id: "456" }), "osm:way/456");
	assert.equal(venueSourceKey("abc", { osm_type: "r", osm_id: -789 }), "osm:relation/789");
	assert.equal(venueSourceKey("abc", { osm_type: "relation", osm_id: 5 }), "osm:relation/5");
	assert.equal(venueSourceKey("51a2b3", { osm_type: "x", osm_id: 1 }), "geoapify:51a2b3");
	assert.equal(venueSourceKey("51a2b3", { osm_type: "n", osm_id: 0 }), "geoapify:51a2b3");
	assert.equal(venueSourceKey("51a2b3", { osm_type: "n", osm_id: 1.5 }), "geoapify:51a2b3");
	assert.equal(venueSourceKey("51a2b3", undefined), "geoapify:51a2b3");
	assert.equal(venueSourceKey("bad id!", {}), undefined);
	assert.equal(venueSourceKey(undefined, {}), undefined);
});

test("source key validation", () => {
	for (const key of ["osm:node/1", "osm:way/123456789", "osm:relation/42", "geoapify:51abc_-9"]) assert.equal(isVenueSourceKey(key), true, key);
	for (const key of ["osm:node/0", "osm:node/01", "osm:area/1", "osm:node/1/", "geoapify:", "geoapify:a b", "OSM:node/1", 1, null, `geoapify:${"a".repeat(201)}`]) {
		assert.equal(isVenueSourceKey(key), false, String(key));
	}
});

test("registrable domains handle www, subdomains and multi-label suffixes", () => {
	assert.equal(registrableDomain("www.kingsarms.co.uk"), "kingsarms.co.uk");
	assert.equal(registrableDomain("mail.bookings.kingsarms.co.uk"), "kingsarms.co.uk");
	assert.equal(registrableDomain("WWW.Example.COM."), "example.com");
	assert.equal(registrableDomain("co.uk"), undefined);
	assert.equal(registrableDomain("localhost"), undefined);
	assert.equal(registrableDomain("192.168.0.1"), undefined);
	assert.equal(registrableDomain("-bad-.com"), undefined);
	assert.equal(websiteRegistrableDomain("kingsarms.co.uk/menu"), "kingsarms.co.uk");
	assert.equal(websiteRegistrableDomain("http://www.kingsarms.co.uk"), "kingsarms.co.uk");
	assert.equal(websiteRegistrableDomain("ftp://kingsarms.co.uk"), undefined);
	assert.equal(websiteRegistrableDomain("https://kingsarms.co.uk@evil.com/"), undefined);
});

test("email domain matching for automatic claims", () => {
	const site = "https://www.kingsarms.co.uk/menu";
	assert.equal(emailMatchesWebsite("owner@kingsarms.co.uk", site), true);
	assert.equal(emailMatchesWebsite("owner@mail.kingsarms.co.uk", site), true);
	assert.equal(emailMatchesWebsite("owner@kingsarms.co.uk.evil.com", site), false, "lookalike suffix");
	assert.equal(emailMatchesWebsite("owner@evilkingsarms.co.uk", site), false);
	assert.equal(emailMatchesWebsite("owner@kingsarms.com", site), false);
	assert.equal(emailMatchesWebsite("owner@co.uk", site), false);
	assert.equal(emailMatchesWebsite("owner@kingsarms.co.uk", "https://kingsarms.co.uk.evil.com"), false);
	assert.equal(emailMatchesWebsite("owner@kingsarms.co.uk", null), false);
	for (const free of ["gmail.com", "outlook.com", "hotmail.co.uk", "yahoo.co.uk", "icloud.com", "proton.me", "btinternet.com"]) {
		assert.equal(emailMatchesWebsite(`someone@${free}`, `https://${free}`), false, free);
	}
	assert.equal(emailMatchesWebsite("someone@facebook.com", "https://www.facebook.com/kingsarms"), false, "shared platforms never match");
	assert.equal(emailMatchesWebsite("someone@wixsite.com", "https://kingsarms.wixsite.com/home"), false);
});

test("the Public Suffix List decides registrable domains (no two-label fallback), failing closed", () => {
	// Multi-label suffixes outside any hand-written list, ICANN and private sections.
	for (const [attacker, victim] of [
		["evil.uk.com", "kingsarms.uk.com"], ["evil.com.pl", "kingsarms.com.pl"], ["evil.co.at", "kingsarms.co.at"],
		["evil.com.es", "kingsarms.com.es"], ["evil.gb.net", "kingsarms.gb.net"], ["evil.co.th", "kingsarms.co.th"],
		["evil.wixsite.com", "kingsarms.wixsite.com"], ["evil.github.io", "kingsarms.github.io"],
	]) {
		assert.equal(emailMatchesWebsite(`a@${attacker}`, `https://${victim}/`), false, `${attacker} vs ${victim}`);
		assert.equal(registrableDomain(`www.${victim}`), victim);
	}
	assert.equal(emailMatchesWebsite("owner@kingsarms.com.pl", "https://www.kingsarms.com.pl"), true);
	assert.equal(emailMatchesWebsite("owner@kingsarms.uk.com", "https://kingsarms.uk.com"), true);
	// A bare platform suffix or an unknown TLD has no registrable domain: never a match.
	assert.equal(registrableDomain("wixsite.com"), undefined);
	assert.equal(registrableDomain("uk.com"), undefined);
	assert.equal(registrableDomain("kingsarms.notarealtld"), undefined);
	assert.equal(emailMatchesWebsite("owner@kingsarms.notarealtld", "https://kingsarms.notarealtld"), false);
	assert.equal(emailMatchesWebsite("owner@wixsite.com", "https://kingsarms.wixsite.com"), false);
});

test("profile helpers", () => {
	assert.equal(profileCapacity({ capacitySeated: 40, capacityStanding: 80 }), 80);
	assert.equal(profileCapacity({ capacitySeated: null, capacityStanding: undefined }), undefined);
	assert.equal(formatPricePerHead({ minPence: 2500, maxPence: 4000 }), "£25–£40 per head");
	assert.equal(formatPricePerHead({ minPence: 2550, maxPence: 2550 }), "£25.50 per head");
	assert.equal(formatPricePerHead({ minPence: 2500, maxPence: null }), "From £25 per head");
	assert.equal(formatPricePerHead({ minPence: null, maxPence: 4000 }), "Up to £40 per head");
	assert.equal(formatPricePerHead(null), "");
	// Tolerant of non-numeric values (stored or forged data never renders "£NaN").
	assert.equal(formatPricePerHead({ minPence: "2500", maxPence: Number.NaN }), "");
	assert.equal(formatPricePerHead("cheap"), "");
	assert.equal(profileCapacity({ capacitySeated: "40", capacityStanding: Number.NaN }), undefined);
});

test("stripProfileFields removes every profile-derived key", () => {
	const stripped = stripProfileFields({ id: "x", tags: { name: "A" }, verified: true, venueId: "v", description: "d", capacitySeated: 1, capacityStanding: 2, pricePerHead: {}, privateHire: true });
	assert.deepEqual(stripped, { id: "x", tags: { name: "A" } });
});
