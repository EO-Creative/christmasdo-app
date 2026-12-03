/**
 * Site-wide roles (migrations/0014_venue_profiles.sql `user_roles`, audited in `role_audit`).
 *
 * Today the only role is `site_admin`: reviews venue claims and new venues, comps listings and manages
 * other site admins (routes/admin.ts). Roles are rows on the account, never configuration, and no code
 * path grants one automatically — the first admin is inserted by hand (README "Site admins").
 *
 * Party organiser, party member and venue manager are per-resource relationships, not roles.
 */
import type { Context } from "hono";
import type { AppEnv } from "../types.ts";
import { getSessionUser, type SessionUser } from "./auth.ts";
import { apiError } from "./http.ts";

export type SiteRole = "site_admin";

/** Upper bound on site admins (keeps the admin list and audit sane). */
export const MAX_SITE_ADMINS = 50;

async function lookupSiteAdmin(c: Context<AppEnv>): Promise<boolean> {
	const user = await getSessionUser(c);
	const db = c.env.DB;
	if (!user || !db) return false;
	try {
		const row = await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'site_admin'").bind(user.id).first();
		return row !== null;
	} catch (error) {
		console.error("site-roles: lookup failed", error instanceof Error ? error.message : "");
		return false;
	}
}

/** True when the signed-in user holds `site_admin`. Cached per request; never throws. */
export function isSiteAdmin(c: Context<AppEnv>): Promise<boolean> {
	let pending = c.get("siteAdmin");
	if (!pending) {
		pending = lookupSiteAdmin(c);
		c.set("siteAdmin", pending);
	}
	return pending;
}

/** The signed-in site admin, or throws 401 (signed out) / 403 (not an admin). */
export async function requireSiteAdmin(c: Context<AppEnv>): Promise<SessionUser> {
	const user = await getSessionUser(c);
	if (!user) throw apiError(401, "Please sign in first.");
	if (!(await isSiteAdmin(c))) throw apiError(403, "Only Christmas Do site admins can do that.");
	return user;
}

/** An audit row for a role change, to run in the same batch (transaction) as the change itself. */
export function roleAuditStatement(
	db: D1Database,
	action: "grant" | "revoke" | "account_deleted",
	actorUserId: string | null,
	targetUserId: string | null,
	role: SiteRole = "site_admin",
	{ onlyAfterChange = false }: { onlyAfterChange?: boolean } = {},
): D1PreparedStatement {
	// onlyAfterChange: write the row only if the batch's previous statement changed something.
	return db.prepare(`INSERT INTO role_audit (id, action, role, actor_user_id, target_user_id, created_at)
		SELECT ?, ?, ?, ?, ?, ? WHERE ? = 0 OR changes() > 0`)
		.bind(crypto.randomUUID(), action, role, actorUserId, targetUserId, Date.now(), onlyAfterChange ? 1 : 0);
}

/** How many accounts hold `site_admin`. */
export async function countSiteAdmins(db: D1Database): Promise<number> {
	return (await db.prepare("SELECT COUNT(*) AS n FROM user_roles WHERE role = 'site_admin'").first<number>("n")) ?? 0;
}
