import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRoute } from "./router.ts";

test("business routes", () => {
	assert.deepEqual(parseRoute("/business", ""), { name: "business" });
	assert.deepEqual(parseRoute("/business/", ""), { name: "business" });
	assert.deepEqual(parseRoute("/business/claim", "?sourceKey=osm%3Anode%2F1"), { name: "business-claim" });
	assert.deepEqual(parseRoute("/business/admin", ""), { name: "business-admin" });
	assert.deepEqual(parseRoute("/business/venues/new", ""), { name: "business-new-venue" });
	assert.deepEqual(parseRoute("/business/venues/abc-123", ""), { name: "business-venue", venueId: "abc-123" });
	assert.deepEqual(parseRoute("/business/venues/a/b", ""), { name: "not-found" });
});
