import assert from "node:assert/strict";
import { test } from "node:test";
import { describeLeg, estimateWalkMinutes, formatDistance, walkingLeg } from "./legs.ts";

test("walking legs use straight-line distance × 1.3 at ~5 km/h", () => {
	assert.equal(formatDistance(649.6), "650 m");
	assert.equal(formatDistance(1450), "1.4 km");
	assert.equal(estimateWalkMinutes(10), 1);
	assert.equal(estimateWalkMinutes(800), 13);

	assert.equal(walkingLeg({ lat: null, lon: null }, { lat: 1, lon: 1 }), undefined);
	const leg = walkingLeg({ lat: 53.8, lon: -1.55 }, { lat: 53.805, lon: -1.55 });
	assert.ok(leg);
	assert.ok(Math.abs(leg.meters - 556) < 2, String(leg.meters));
	assert.equal(leg.minutes, 9);
	assert.match(leg.directionsUrl, /^https:\/\/www\.openstreetmap\.org\/directions\?engine=fossgis_osrm_foot&route=53\.8%2C-1\.55%3B53\.805%2C-1\.55$/);
	assert.equal(describeLeg(leg), "556 m in a straight line · roughly 9 min walk");
	assert.equal(describeLeg({ meters: 5, minutes: 1, directionsUrl: "" }), "Same spot, or right next door");
});
