/**
 * Site admin tools (role `site_admin`, lib/site-roles.ts). Mounted at /api/admin. Every route requires
 * a signed-in site admin (401 / 403 otherwise). Only these routes return other people's emails.
 *
 *   GET    /queue                       pending venue claims and new venues awaiting review
 *   GET    /venues?q=                   venues (latest 100, optional name filter) with listing state
 *   POST   /claims/:claimId/decision    { decision: "approve" | "reject", transferOwnership? }
 *   POST   /venues/:venueId/review      { decision: "approve" | "reject" } publish / unpublish a venue
 *   POST   /venues/:venueId/comp        { comped: boolean } free listing (listing_status 'comped')
 *   GET    /site-admins                 admins + recent role audit
 *   POST   /site-admins                 { email } grant site_admin to an existing account
 *   DELETE /site-admins/:userId         revoke (never the last admin)
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { normaliseEmail } from "../lib/auth.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { countSiteAdmins, MAX_SITE_ADMINS, requireSiteAdmin, roleAuditStatement } from "../lib/site-roles.ts";
import { isValidUuid } from "../lib/validation.ts";
import { findVenue, toManagedVenueDto, VENUE_COLUMNS, type VenueRow } from "../lib/venues.ts";

export const adminRoutes = new Hono<AppEnv>();

// Every route below is admin-only.
adminRoutes.use("*", async (c, next) => {
	await requireSiteAdmin(c);
	await next();
});

function uuidParam(value: string | undefined, label: string): string {
	if (!isValidUuid(value)) throw apiError(400, `This ${label} id is invalid.`);
	return value.toLowerCase();
}

adminRoutes.get("/queue", async (c) => {
	const db = requireDb(c);
	const now = Date.now();
	const [claims, venues] = await Promise.all([
		db.prepare(`
			SELECT c.id AS claim_id, c.method, c.note, c.created_at AS claim_created_at, u.email AS claimant_email, u.display_name AS claimant_name,
				EXISTS (SELECT 1 FROM venue_managers m WHERE m.venue_id = c.venue_id AND m.role = 'owner') AS venue_has_owner,
				${VENUE_COLUMNS}
			FROM venue_claims c JOIN users u ON u.id = c.user_id JOIN venues v ON v.id = c.venue_id
			WHERE c.status = 'pending' ORDER BY c.created_at ASC LIMIT 200
		`).all<VenueRow & { claim_id: string; claim_created_at: number; method: string; note: string | null; claimant_email: string; claimant_name: string | null; venue_has_owner: number }>(),
		db.prepare(`
			SELECT ${VENUE_COLUMNS}, u.email AS creator_email
			FROM venues v LEFT JOIN users u ON u.id = v.created_by_user_id
			WHERE v.status = 'pending_review' ORDER BY v.updated_at ASC LIMIT 200
		`).all<VenueRow & { creator_email: string | null }>(),
	]);
	noStore(c);
	return c.json({
		claims: claims.results.map((row) => ({
			id: row.claim_id,
			createdAt: row.claim_created_at,
			claimant: { email: row.claimant_email, displayName: row.claimant_name },
			method: row.method,
			note: row.note,
			venueHasOwner: row.venue_has_owner === 1,
			venue: toManagedVenueDto(row, null, now),
		})),
		venues: venues.results.map((row) => ({ creatorEmail: row.creator_email, venue: toManagedVenueDto(row, null, now) })),
	});
});

adminRoutes.get("/venues", async (c) => {
	const db = requireDb(c);
	const q = (c.req.query("q") ?? "").trim().slice(0, 100);
	const now = Date.now();
	const { results } = await db.prepare(`
		SELECT ${VENUE_COLUMNS}, (SELECT u.email FROM venue_managers m JOIN users u ON u.id = m.user_id
			WHERE m.venue_id = v.id AND m.role = 'owner') AS owner_email
		FROM venues v WHERE (? = '' OR v.name LIKE '%' || ? || '%' ESCAPE '\\')
		ORDER BY v.updated_at DESC LIMIT 100
	`).bind(q, q.replace(/[\\%_]/g, (match) => `\\${match}`)).all<VenueRow & { owner_email: string | null }>();
	noStore(c);
	return c.json({ venues: results.map((row) => ({ ownerEmail: row.owner_email, venue: toManagedVenueDto(row, null, now) })) });
});

adminRoutes.post("/claims/:claimId/decision", async (c) => {
	const admin = await requireSiteAdmin(c);
	const db = requireDb(c);
	const claimId = uuidParam(c.req.param("claimId"), "claim");
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["decision", "transferOwnership"]);
	if (body.decision !== "approve" && body.decision !== "reject") throw apiError(400, "Decide approve or reject.");
	if (body.transferOwnership !== undefined && typeof body.transferOwnership !== "boolean") throw apiError(400, "transferOwnership must be true or false.");
	const claim = await db.prepare("SELECT id, venue_id, user_id, status FROM venue_claims WHERE id = ?").bind(claimId)
		.first<{ id: string; venue_id: string; user_id: string; status: string }>();
	if (!claim) throw apiError(404, "That claim doesn't exist.");
	if (claim.status !== "pending") throw apiError(409, "That claim has already been decided.");
	const now = Date.now();
	const decide = (status: "approved" | "rejected") =>
		db.prepare("UPDATE venue_claims SET status = ?, decided_at = ?, decided_by_user_id = ? WHERE id = ? AND status = 'pending'")
			.bind(status, now, admin.id, claim.id);

	if (body.decision === "reject") {
		await decide("rejected").run();
		noStore(c);
		return c.json({ ok: true, status: "rejected" });
	}
	const owner = await db.prepare("SELECT user_id FROM venue_managers WHERE venue_id = ? AND role = 'owner'").bind(claim.venue_id)
		.first<string>("user_id");
	if (owner && owner !== claim.user_id && body.transferOwnership !== true) {
		throw apiError(409, "This venue already has an owner. Reject the claim, or approve it with “transfer ownership”.");
	}
	await db.batch([
		decide("approved"),
		db.prepare("DELETE FROM venue_managers WHERE venue_id = ? AND role = 'owner' AND user_id <> ?").bind(claim.venue_id, claim.user_id),
		db.prepare(`INSERT INTO venue_managers (venue_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)
			ON CONFLICT (venue_id, user_id) DO UPDATE SET role = 'owner'`).bind(claim.venue_id, claim.user_id, now),
		db.prepare("UPDATE venues SET status = 'published', updated_at = ? WHERE id = ? AND status = 'draft'").bind(now, claim.venue_id),
	]);
	noStore(c);
	return c.json({ ok: true, status: "approved" });
});

adminRoutes.post("/venues/:venueId/review", async (c) => {
	const db = requireDb(c);
	const venueId = uuidParam(c.req.param("venueId"), "venue");
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["decision"]);
	if (body.decision !== "approve" && body.decision !== "reject") throw apiError(400, "Decide approve or reject.");
	const venue = await findVenue(db, venueId);
	if (!venue) throw apiError(404, "That venue doesn't exist.");
	await db.prepare("UPDATE venues SET status = ?, updated_at = ? WHERE id = ?")
		.bind(body.decision === "approve" ? "published" : "rejected", Date.now(), venue.id).run();
	const updated = await findVenue(db, venue.id);
	noStore(c);
	return c.json({ venue: toManagedVenueDto(updated!, null) });
});

adminRoutes.post("/venues/:venueId/comp", async (c) => {
	const db = requireDb(c);
	const venueId = uuidParam(c.req.param("venueId"), "venue");
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["comped"]);
	if (typeof body.comped !== "boolean") throw apiError(400, "comped must be true or false.");
	const venue = await findVenue(db, venueId);
	if (!venue) throw apiError(404, "That venue doesn't exist.");
	const now = Date.now();
	// Un-comping falls back to whatever billing last paid for.
	await db.prepare(`UPDATE venues SET listing_status = CASE WHEN ? THEN 'comped'
		WHEN listing_active_until > ? THEN 'active' ELSE 'inactive' END, updated_at = ? WHERE id = ?`)
		.bind(body.comped ? 1 : 0, now, now, venue.id).run();
	const updated = await findVenue(db, venue.id);
	noStore(c);
	return c.json({ venue: toManagedVenueDto(updated!, null) });
});

/* ----- Site admins ----- */

adminRoutes.get("/site-admins", async (c) => {
	const db = requireDb(c);
	const [admins, audit] = await Promise.all([
		db.prepare(`SELECT u.id, u.email, u.display_name, r.created_at, g.email AS granted_by_email
			FROM user_roles r JOIN users u ON u.id = r.user_id LEFT JOIN users g ON g.id = r.granted_by_user_id
			WHERE r.role = 'site_admin' ORDER BY r.created_at ASC, u.id LIMIT ?`).bind(MAX_SITE_ADMINS)
			.all<{ id: string; email: string; display_name: string | null; created_at: number; granted_by_email: string | null }>(),
		db.prepare(`SELECT a.id, a.action, a.role, a.created_at, actor.email AS actor_email, target.email AS target_email
			FROM role_audit a LEFT JOIN users actor ON actor.id = a.actor_user_id LEFT JOIN users target ON target.id = a.target_user_id
			ORDER BY a.created_at DESC, a.id LIMIT 50`)
			.all<{ id: string; action: string; role: string; created_at: number; actor_email: string | null; target_email: string | null }>(),
	]);
	noStore(c);
	return c.json({
		admins: admins.results.map((row) => ({
			userId: row.id, email: row.email, displayName: row.display_name, grantedAt: row.created_at, grantedByEmail: row.granted_by_email,
		})),
		audit: audit.results.map((row) => ({
			id: row.id, action: row.action, role: row.role, createdAt: row.created_at, actorEmail: row.actor_email, targetEmail: row.target_email,
		})),
	});
});

adminRoutes.post("/site-admins", async (c) => {
	const admin = await requireSiteAdmin(c);
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 1024 });
	rejectUnknownKeys(body, ["email"]);
	const email = normaliseEmail(body.email);
	if (!email) throw apiError(400, "Enter a valid email address.");
	const target = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first<string>("id");
	if (!target) throw apiError(404, "No account uses that email. Ask them to sign in once first.");
	const existing = await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'site_admin'").bind(target).first();
	if (existing) throw apiError(409, "That account is already a site admin.");
	if ((await countSiteAdmins(db)) >= MAX_SITE_ADMINS) throw apiError(409, `There can be at most ${MAX_SITE_ADMINS} site admins.`);
	await db.batch([
		db.prepare("INSERT INTO user_roles (user_id, role, granted_by_user_id, created_at) VALUES (?, 'site_admin', ?, ?)").bind(target, admin.id, Date.now()),
		roleAuditStatement(db, "grant", admin.id, target),
	]);
	noStore(c);
	return c.json({ ok: true }, 201);
});

adminRoutes.delete("/site-admins/:userId", async (c) => {
	const admin = await requireSiteAdmin(c);
	const db = requireDb(c);
	const userId = uuidParam(c.req.param("userId"), "account");
	const existing = await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'site_admin'").bind(userId).first();
	if (!existing) throw apiError(404, "That account isn't a site admin.");
	// Atomic last-admin guard: the delete only happens while another admin remains.
	// The audit row is written in the same transaction, only when the delete happened.
	const [removed] = await db.batch([
		db.prepare(`DELETE FROM user_roles WHERE user_id = ? AND role = 'site_admin'
			AND (SELECT COUNT(*) FROM user_roles WHERE role = 'site_admin') > 1`).bind(userId),
		roleAuditStatement(db, "revoke", admin.id, userId, "site_admin", { onlyAfterChange: true }),
	]);
	if (!removed.meta.changes) throw apiError(409, "You can't remove the last site admin. Add another admin first.");
	noStore(c);
	return c.json({ ok: true });
});
