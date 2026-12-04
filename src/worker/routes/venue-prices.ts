/**
 * Organiser price reports: "what we paid per head" for a venue the party searched for. Feeds the
 * "Organisers paid about £X–£Y per head" line in venue details (lib/venue-details.ts organiserPrice),
 * which never says who reported. Mounted at /api/parties/:partyId/venue-prices. Organiser only.
 *
 *   GET    /                    → { reports: PartyPriceReportDto[] }
 *   PUT    /                    { venueKey, pricePerHeadPence } → { report }   (one per venue per party; upsert)
 *   DELETE /?venueKey=<key>     → { deleted: true }
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { requireAdmin } from "../lib/party-auth.ts";
import { formatPence } from "../lib/money.ts";
import {
	isVenueDetailsKey, MAX_PRICE_REPORTS_PER_PARTY, PRICE_REPORT_MAX_PENCE, PRICE_REPORT_MIN_PENCE, type PartyPriceReportDto,
} from "../../shared/venue-details.ts";

export const venuePriceRoutes = new Hono<AppEnv>();

/** Only the party's most recent searches are checked for the venue. */
const SEARCHES_CHECKED = 20;

const normaliseKey = (key: string) => key.startsWith("venue:") ? key.toLowerCase() : key;

venuePriceRoutes.get("/", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const { results } = await requireDb(c).prepare(`
		SELECT venue_key, price_per_head_pence, updated_at FROM venue_price_reports WHERE party_id = ? ORDER BY updated_at DESC LIMIT ?
	`).bind(party.id, MAX_PRICE_REPORTS_PER_PARTY).all<{ venue_key: string; price_per_head_pence: number; updated_at: number }>();
	noStore(c);
	const reports: PartyPriceReportDto[] = results.map((row) => ({ venueKey: row.venue_key, pricePerHeadPence: row.price_per_head_pence, updatedAt: row.updated_at }));
	return c.json({ reports });
});

venuePriceRoutes.put("/", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 2048 });
	rejectUnknownKeys(body, ["venueKey", "pricePerHeadPence"]);
	if (!isVenueDetailsKey(body.venueKey)) throw apiError(400, "Choose a venue from the party’s venue search.");
	const price = body.pricePerHeadPence;
	if (typeof price !== "number" || !Number.isSafeInteger(price) || price < PRICE_REPORT_MIN_PENCE || price > PRICE_REPORT_MAX_PENCE) {
		throw apiError(400, `Enter the price per head between ${formatPence(PRICE_REPORT_MIN_PENCE, "GBP")} and ${formatPence(PRICE_REPORT_MAX_PENCE, "GBP")}.`);
	}
	const venueKey = normaliseKey(body.venueKey);
	// The venue must be one the party searched for (its sourceKey, or a profile venue's "venue:<uuid>" id).
	const inSearch = await db.prepare(`
		SELECT 1 FROM (SELECT search_json FROM searches WHERE party_id = ? ORDER BY created_at DESC LIMIT ?) s,
			json_each(s.search_json, '$.results') r, json_each(r.value) v
		WHERE json_extract(v.value, '$.sourceKey') = ? OR lower(json_extract(v.value, '$.id')) = ?
		LIMIT 1
	`).bind(party.id, SEARCHES_CHECKED, venueKey, venueKey).first();
	if (!inSearch) throw apiError(409, "You can only report prices for venues from this party’s venue search.");

	const now = Date.now();
	const result = await db.prepare(`
		INSERT INTO venue_price_reports (party_id, venue_key, reporter_user_id, price_per_head_pence, created_at, updated_at)
		SELECT ?, ?, ?, ?, ?, ?
		WHERE (SELECT COUNT(*) FROM venue_price_reports WHERE party_id = ?) < ?
			OR EXISTS (SELECT 1 FROM venue_price_reports WHERE party_id = ? AND venue_key = ?)
		ON CONFLICT (party_id, venue_key) DO UPDATE SET
			price_per_head_pence = excluded.price_per_head_pence, reporter_user_id = excluded.reporter_user_id, updated_at = excluded.updated_at
	`).bind(party.id, venueKey, party.organiser_user_id, price, now, now, party.id, MAX_PRICE_REPORTS_PER_PARTY, party.id, venueKey).run();
	if (!result.meta.changes) throw apiError(409, `A party can report prices for up to ${MAX_PRICE_REPORTS_PER_PARTY} venues.`);
	noStore(c);
	const report: PartyPriceReportDto = { venueKey, pricePerHeadPence: price, updatedAt: now };
	return c.json({ report });
});

venuePriceRoutes.delete("/", async (c) => {
	const party = await requireAdmin(c, c.req.param("partyId")!);
	const key = c.req.query("venueKey");
	if (!isVenueDetailsKey(key)) throw apiError(400, "Choose a venue from the party’s venue search.");
	const result = await requireDb(c).prepare("DELETE FROM venue_price_reports WHERE party_id = ? AND venue_key = ?")
		.bind(party.id, normaliseKey(key)).run();
	if (!result.meta.changes) throw apiError(404, "There’s no price report for that venue.");
	return c.json({ deleted: true });
});
