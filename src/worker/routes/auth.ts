/**
 * Passwordless sign-in. Mounted at /api/auth.
 *
 *   POST   /magic-link            { email, returnTo?, partyId?, memberId? } → 202 { ok, message } (always the
 *                                 same answer: never reveals whether an account exists). Sets the
 *                                 __Host-cd_login nonce cookie that ties the link to this browser.
 *   POST   /verify/preview        { token } → { email (masked), membership | null } — read-only, never consumes
 *   POST   /verify                { token, linkMembership? } → { user, returnTo, linked } and the session cookie
 *   GET    /me                    { user | null, parties: [...] } (organised and joined)
 *   PATCH  /me                    { displayName }
 *   DELETE /me                    delete the account (refused while it organises a party or is the last site
 *                                 admin; venue listings it pays for are cancelled at Stripe first)
 *   POST   /sign-out              end this session (this device forgets account-linked memberships)
 *   POST   /sign-out-everywhere   end every session of this account
 *
 * Verifying is two-step: the /auth/verify page previews the link and only a click signs in, so mail
 * scanners that run JavaScript can't use links up, and a forwarded link shows whose account it is.
 *
 * Membership linking (an invitee adding an email to their place in a party) happens only when the
 * person asks for it on the confirmation page AND the link is opened in the browser that requested it
 * (login nonce) or that already is that member, AND the requesting browser still owns the row, AND
 * the row has no other account. Anything else is a plain sign-in. See lib/auth.ts for tokens and cookies.
 */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../types.ts";
import { publicOrigin } from "../../shared/origin.ts";
import {
	MAGIC_LINK_TTL_MS, SESSION_TTL_MS, clearSessionCookie, generateToken, getSessionUser, isValidToken, issueLoginNonce,
	loginNonceHash, maskEmail, normaliseEmail, rateLimitAddress, rateLimitMailbox, rateLimitNetwork, requireUser, safeReturnTo,
	setSessionCookie, toUserDto,
} from "../lib/auth.ts";
import { signInEmail } from "../lib/auth-email.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { MailUnavailableError, sendMail } from "../lib/mailer.ts";
import { MAX_PARTY_MEMBERS } from "../lib/parties.ts";
import { findMemberByBrowser, getBrowserId, getMember, hashToken, requireParty } from "../lib/party-auth.ts";
import { countSiteAdmins } from "../lib/site-roles.ts";
import { isValidUuid, optionalText } from "../lib/validation.ts";
import { cancelBillingForAccountDeletion } from "../lib/billing.ts";
import { venueAccountDeletion } from "../lib/venues.ts";

export const authRoutes = new Hono<AppEnv>();

export const RATE_WINDOW_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
/** Per (mailbox, client network) per hour: one network can't lock a person out of their own inbox. */
export const MAX_LINKS_PER_EMAIL_NETWORK = 5;
/** Per mailbox from anywhere, per hour and per day. */
export const MAX_LINKS_PER_EMAIL = 20;
export const MAX_LINKS_PER_EMAIL_PER_DAY = 30;
/** Per client address, and per network (IPv4 /24, IPv6 /64), per hour. */
export const MAX_LINKS_PER_IP = 20;
export const MAX_LINKS_PER_NETWORK = 60;
/**
 * Above this many sign-in emails in an hour a warning is logged. Deliberately not a hard cap: a global
 * cap lets a handful of networks block every sign-in. Cloudflare's own daily sending quota bounds cost.
 */
export const GLOBAL_LINKS_WARN_PER_HOUR = 300;

export const MAGIC_LINK_SENT_MESSAGE = "Check your inbox: if that address can receive email, a sign-in link is on its way.";
const invalidLinkMessage = "This sign-in link has expired or has already been used. Request a new one and use the latest email.";

/**
 * Counts one request against `key` in the window and returns the new count. Atomic (upsert), so
 * concurrent requests can't both slip under the limit.
 */
async function bumpRateLimit(db: D1Database, key: string, windowStart: number): Promise<number> {
	const count = await db.prepare(`
		INSERT INTO auth_rate_limits (key, window_start, count) VALUES (?, ?, 1)
		ON CONFLICT (key, window_start) DO UPDATE SET count = count + 1
		RETURNING count
	`).bind(key, windowStart).first<number>("count");
	return count ?? 1;
}

const tooMany = () => apiError(429, "That’s a lot of sign-in links. Please wait a while (up to an hour) before asking for another.");

authRoutes.post("/magic-link", async (c) => {
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 4096, invalidMessage: "Send your email address as JSON." });
	rejectUnknownKeys(body, ["email", "returnTo", "partyId", "memberId"]);
	const email = normaliseEmail(body.email);
	if (!email) throw apiError(400, "Enter a valid email address, like name@company.com.");

	let returnTo: string | null = null;
	if (body.returnTo !== undefined && body.returnTo !== null) {
		returnTo = safeReturnTo(body.returnTo) ?? null;
		if (!returnTo) throw apiError(400, "The page to return to must be a page on Christmas Do.");
	}

	let partyId: string | null = null;
	let partyName: string | null = null;
	let memberId: string | null = null;
	let memberName: string | null = null;
	let requesterBrowserId: string | null = null;
	if (body.partyId !== undefined && body.partyId !== null) {
		if (!isValidUuid(body.partyId)) throw apiError(400, "This party link is invalid.");
		const party = await requireParty(c, body.partyId.toLowerCase());
		partyId = party.id;
		partyName = party.name;
	}
	if (body.memberId !== undefined && body.memberId !== null) {
		if (!partyId) throw apiError(400, "Say which party the membership belongs to.");
		if (!isValidUuid(body.memberId)) throw apiError(400, "The member id is invalid.");
		// Only the caller's own membership, held by this browser (not merely by a session).
		const browserId = getBrowserId(c);
		const caller = await getMember(c, partyId);
		const byBrowser = browserId ? await findMemberByBrowser(db, partyId, browserId) : undefined;
		if (!caller || caller.id !== body.memberId.toLowerCase() || byBrowser?.id !== caller.id) {
			throw apiError(403, "You can only add an email to your own place in this party.");
		}
		memberId = caller.id;
		memberName = caller.name;
		requesterBrowserId = browserId ?? null;
	}

	const now = Date.now();
	const hour = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
	const day = Math.floor(now / DAY_MS) * DAY_MS;
	// Only hashes are stored, never the raw IP or email. CF-Connecting-IP is always set in production;
	// without it (local tools) the per-mailbox limits still apply. Addresses count per real mailbox (no
	// +tags, Gmail dots) and networks per IPv4 /24 or IPv6 /64, so neither can be varied to dodge them.
	const ip = c.req.header("CF-Connecting-IP");
	const network = ip ? rateLimitNetwork(ip) : "unknown";
	if (ip && (await bumpRateLimit(db, `ip:${await hashToken(rateLimitAddress(ip))}`, hour)) > MAX_LINKS_PER_IP) throw tooMany();
	if (ip && (await bumpRateLimit(db, `net:${await hashToken(network)}`, hour)) > MAX_LINKS_PER_NETWORK) throw tooMany();
	const mailbox = rateLimitMailbox(email);
	const mailboxHash = await hashToken(mailbox);
	if ((await bumpRateLimit(db, `email-net:${await hashToken(`${mailbox} ${network}`)}`, hour)) > MAX_LINKS_PER_EMAIL_NETWORK) throw tooMany();
	if ((await bumpRateLimit(db, `email:${mailboxHash}`, hour)) > MAX_LINKS_PER_EMAIL) throw tooMany();
	if ((await bumpRateLimit(db, `email-day:${mailboxHash}`, day)) > MAX_LINKS_PER_EMAIL_PER_DAY) throw tooMany();
	if ((await bumpRateLimit(db, "global", hour)) === GLOBAL_LINKS_WARN_PER_HOUR + 1) {
		console.warn(`auth: more than ${GLOBAL_LINKS_WARN_PER_HOUR} sign-in links requested this hour`);
	}

	const token = generateToken();
	const nonce = issueLoginNonce(c);
	await db.batch([
		db.prepare(`INSERT INTO magic_links (token_hash, email, purpose, party_id, member_id, requester_browser_id, login_nonce_hash,
			return_to, created_at, expires_at) VALUES (?, ?, 'sign_in', ?, ?, ?, ?, ?, ?, ?)`)
			.bind(await hashToken(token), email, partyId, memberId, requesterBrowserId, await hashToken(nonce), returnTo, now, now + MAGIC_LINK_TTL_MS),
		// Opportunistic clean-up of old rate-limit windows and spent or expired links.
		db.prepare("DELETE FROM auth_rate_limits WHERE window_start < ?").bind(now - 2 * DAY_MS),
		db.prepare("DELETE FROM magic_links WHERE expires_at < ?").bind(now - DAY_MS),
	]);

	// The token travels in the fragment, which browsers never send to servers or in Referer headers.
	const link = `${publicOrigin(c.req.url, { pinned: true })}/auth/verify#token=${token}`;
	try {
		// "rejected" (suppressed / refused recipient) is answered exactly like "sent". The party and
		// member names only appear for a validated membership link (no attacker-chosen text otherwise).
		await sendMail(c.env, signInEmail({ to: email, link, membership: memberId && partyName && memberName ? { partyName, memberName } : null }));
	} catch (error) {
		if (error instanceof MailUnavailableError) {
			throw apiError(503, "We couldn’t send sign-in emails just now. Please try again in a few minutes.");
		}
		throw error;
	}
	noStore(c);
	return c.json({ ok: true, message: MAGIC_LINK_SENT_MESSAGE }, 202);
});

interface PendingLink {
	email: string;
	party_id: string | null;
	member_id: string | null;
	requester_browser_id: string | null;
	login_nonce_hash: string | null;
	return_to: string | null;
}

async function readToken(c: Context<AppEnv>, allowed: readonly string[]): Promise<{ token: string; body: Record<string, unknown> }> {
	const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Send the sign-in token as JSON." });
	rejectUnknownKeys(body, allowed);
	if (!isValidToken(body.token)) throw apiError(400, invalidLinkMessage);
	return { token: body.token, body };
}

/**
 * Whether verifying this link from this request may link its membership: the link names a member,
 * it is opened in the requesting browser (login nonce) or in a browser that already is that member,
 * the requesting browser still owns the row, the row has no other account, and the verifying browser
 * holds no different membership in that party. Returns the party and member names when it may.
 */
async function membershipToLink(
	c: Context<AppEnv>, db: D1Database, link: PendingLink,
): Promise<{ partyName: string; memberName: string } | undefined> {
	if (!link.party_id || !link.member_id || !link.requester_browser_id) return undefined;
	const row = await db.prepare(`
		SELECT m.name AS member_name, p.name AS party_name, m.user_id,
			(m.browser_id = ? OR EXISTS (SELECT 1 FROM member_devices d WHERE d.member_id = m.id AND d.browser_id = ?)) AS requester_owns
		FROM party_members m JOIN parties p ON p.id = m.party_id
		WHERE m.id = ? AND m.party_id = ?
	`).bind(link.requester_browser_id, link.requester_browser_id, link.member_id, link.party_id)
		.first<{ member_name: string; party_name: string; user_id: string | null; requester_owns: number }>();
	if (!row || row.requester_owns !== 1) return undefined;
	const existingUser = await db.prepare("SELECT id FROM users WHERE email = ?").bind(link.email).first<string>("id");
	if (row.user_id && row.user_id !== existingUser) return undefined;
	if (existingUser) {
		// One membership per account per party; merging two memberships is out of scope.
		const other = await db.prepare("SELECT 1 FROM party_members WHERE party_id = ? AND user_id = ? AND id <> ?")
			.bind(link.party_id, existingUser, link.member_id).first();
		if (other) return undefined;
	}

	const browserId = getBrowserId(c);
	const browserMember = browserId ? await findMemberByBrowser(db, link.party_id, browserId) : undefined;
	if (browserMember && browserMember.id !== link.member_id) return undefined;
	const nonceHash = await loginNonceHash(c);
	const sameBrowser = nonceHash !== undefined && nonceHash === link.login_nonce_hash;
	if (!sameBrowser && browserMember?.id !== link.member_id) return undefined;
	return { partyName: row.party_name, memberName: row.member_name };
}

async function loadPendingLink(db: D1Database, token: string): Promise<PendingLink | undefined> {
	const link = await db.prepare(`
		SELECT email, party_id, member_id, requester_browser_id, login_nonce_hash, return_to FROM magic_links
		WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
	`).bind(await hashToken(token), Date.now()).first<PendingLink>();
	return link ?? undefined;
}

/** Read-only: what confirming this link would do. Never consumes it (scanners may call this freely). */
authRoutes.post("/verify/preview", async (c) => {
	const db = requireDb(c);
	const { token } = await readToken(c, ["token"]);
	const link = await loadPendingLink(db, token);
	if (!link) throw apiError(400, invalidLinkMessage);
	const membership = await membershipToLink(c, db, link);
	noStore(c);
	return c.json({ email: maskEmail(link.email), membership: membership ?? null });
});

authRoutes.post("/verify", async (c) => {
	const db = requireDb(c);
	const { token, body } = await readToken(c, ["token", "linkMembership"]);
	if (body.linkMembership !== undefined && typeof body.linkMembership !== "boolean") throw apiError(400, "linkMembership must be true or false.");
	const link = await loadPendingLink(db, token);
	if (!link) throw apiError(400, invalidLinkMessage);
	const shouldLink = body.linkMembership === true && (await membershipToLink(c, db, link)) !== undefined;

	const tokenHash = await hashToken(token);
	const sessionToken = generateToken();
	const sessionHash = await hashToken(sessionToken);
	const now = Date.now();
	const userAgent = (c.req.header("User-Agent") ?? "").slice(0, 200) || null;
	const previous = await getSessionUser(c);
	// One transaction: consume the link (single use), create or update the account, start the session
	// and, when allowed, link the membership. Every later statement is keyed on this request's session
	// hash being written to the link, so a concurrent second click changes nothing.
	const consumed = `EXISTS (SELECT 1 FROM magic_links l WHERE l.token_hash = ? AND l.session_hash = ?)`;
	const statements = [
		db.prepare(`UPDATE magic_links SET used_at = ?, session_hash = ?
			WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email, return_to`)
			.bind(now, sessionHash, tokenHash, now),
		db.prepare(`INSERT INTO users (id, email, display_name, created_at, last_login_at)
			SELECT ?, l.email, NULL, ?, ? FROM magic_links l WHERE l.token_hash = ? AND l.session_hash = ?
			ON CONFLICT (email) DO UPDATE SET last_login_at = excluded.last_login_at`)
			.bind(crypto.randomUUID(), now, now, tokenHash, sessionHash),
		db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent)
			SELECT ?, u.id, ?, ?, ?, ? FROM magic_links l JOIN users u ON u.email = l.email
			WHERE l.token_hash = ? AND l.session_hash = ?`)
			.bind(sessionHash, now, now + SESSION_TTL_MS, now, userAgent, tokenHash, sessionHash),
	];
	if (shouldLink && link.member_id && link.party_id && link.requester_browser_id) {
		// The same ownership rules as the check above, re-asserted inside the transaction (the link may
		// have been revoked by an unlink since, which sets member_id to NULL).
		statements.push(db.prepare(`
			UPDATE party_members SET user_id = (SELECT id FROM users WHERE email = ?), claimable = 0
			WHERE id = ? AND party_id = ?
				AND EXISTS (SELECT 1 FROM magic_links l WHERE l.token_hash = ? AND l.session_hash = ? AND l.member_id = party_members.id)
				AND (party_members.browser_id = ? OR EXISTS (SELECT 1 FROM member_devices d WHERE d.member_id = party_members.id AND d.browser_id = ?))
				AND (party_members.user_id IS NULL OR party_members.user_id = (SELECT id FROM users WHERE email = ?))
				AND NOT EXISTS (SELECT 1 FROM party_members o WHERE o.party_id = party_members.party_id AND o.id <> party_members.id
					AND o.user_id = (SELECT id FROM users WHERE email = ?))
		`).bind(link.email, link.member_id, link.party_id, tokenHash, sessionHash, link.requester_browser_id,
			link.requester_browser_id, link.email, link.email));
	}
	if (previous) statements.push(db.prepare(`DELETE FROM sessions WHERE token_hash = ? AND ${consumed}`).bind(previous.session_hash, tokenHash, sessionHash));
	statements.push(db.prepare(`DELETE FROM sessions WHERE expires_at < ? AND ${consumed}`).bind(now, tokenHash, sessionHash));
	const results = await db.batch(statements);
	const used = results[0].results[0] as { email: string; return_to: string | null } | undefined;
	if (!used) throw apiError(400, invalidLinkMessage);
	const user = await db.prepare("SELECT id, email, display_name FROM users WHERE email = ?").bind(used.email)
		.first<{ id: string; email: string; display_name: string | null }>();
	if (!user) throw apiError(503, "Could not sign you in. Please request a new link.");
	setSessionCookie(c, sessionToken);
	const linked = shouldLink && (results[3]?.meta.changes ?? 0) > 0;

	noStore(c);
	return c.json({ user: toUserDto(user), returnTo: used.return_to, linked });
});

interface AccountPartyRow {
	id: string;
	name: string;
	event_date: string | null;
	start_time: string | null;
	is_organiser: number;
	member_name: string | null;
}

authRoutes.get("/me", async (c) => {
	noStore(c);
	const user = await getSessionUser(c);
	if (!user) return c.json({ user: null, parties: [] });
	const { results } = await requireDb(c).prepare(`
		SELECT p.id, p.name, p.event_date, p.start_time, p.organiser_user_id = ? AS is_organiser,
			(SELECT m.name FROM party_members m WHERE m.party_id = p.id AND m.user_id = ?) AS member_name
		FROM parties p
		WHERE p.organiser_user_id = ? OR p.id IN (SELECT party_id FROM party_members WHERE user_id = ?)
		ORDER BY p.event_date IS NULL, p.event_date, p.created_at DESC
		LIMIT ?
	`).bind(user.id, user.id, user.id, user.id, MAX_PARTY_MEMBERS).all<AccountPartyRow>();
	return c.json({
		user: toUserDto(user),
		parties: results.map((row) => ({
			id: row.id,
			name: row.name,
			eventDate: row.event_date,
			startTime: row.start_time,
			role: row.is_organiser === 1 ? "organiser" : "guest",
			memberName: row.member_name,
		})),
	});
});

authRoutes.patch("/me", async (c) => {
	const user = await requireUser(c);
	const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Send your details as JSON." });
	rejectUnknownKeys(body, ["displayName"]);
	if (body.displayName === undefined) throw apiError(400, "Nothing to update.");
	const displayName = optionalText(body.displayName, "Display name", { max: 60 });
	const updated = await requireDb(c).prepare("UPDATE users SET display_name = ? WHERE id = ? RETURNING id, email, display_name")
		.bind(displayName, user.id).first<{ id: string; email: string; display_name: string | null }>();
	if (!updated) throw apiError(401, "Please sign in first.");
	noStore(c);
	return c.json({ user: toUserDto(updated) });
});

/**
 * This browser forgets the account's memberships: its device rows go and, where it is the member's
 * first browser, browser_id is cleared. The account still reaches those memberships after signing in
 * again, and nobody else using this browser afterwards acts as that member.
 */
function forgetBrowserStatements(db: D1Database, userId: string, browserId: string | undefined): D1PreparedStatement[] {
	if (!browserId) return [];
	return [
		db.prepare(`DELETE FROM member_devices WHERE browser_id = ?
			AND member_id IN (SELECT id FROM party_members WHERE user_id = ?)`).bind(browserId, userId),
		db.prepare("UPDATE party_members SET browser_id = NULL WHERE browser_id = ? AND user_id = ?").bind(browserId, userId),
	];
}

authRoutes.post("/sign-out", async (c) => {
	const db = requireDb(c);
	const user = await getSessionUser(c);
	if (user) {
		await db.batch([
			db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(user.session_hash),
			...forgetBrowserStatements(db, user.id, getBrowserId(c)),
		]);
	}
	clearSessionCookie(c);
	noStore(c);
	return c.json({ ok: true });
});

authRoutes.post("/sign-out-everywhere", async (c) => {
	const db = requireDb(c);
	const user = await requireUser(c);
	await db.batch([
		db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id),
		...forgetBrowserStatements(db, user.id, getBrowserId(c)),
	]);
	clearSessionCookie(c);
	noStore(c);
	return c.json({ ok: true });
});

authRoutes.delete("/me", async (c) => {
	const db = requireDb(c);
	const user = await requireUser(c);
	const organised = await db.prepare("SELECT COUNT(*) AS n FROM parties WHERE organiser_user_id = ?").bind(user.id).first<number>("n");
	if (organised) {
		throw apiError(409, organised === 1
			? "You organise a party. Delete it first (Overview → Delete party), then delete your account."
			: `You organise ${organised} parties. Delete them first (Overview → Delete party), then delete your account.`);
	}
	// Site roles cascade, but the last site admin can't leave the site without one.
	const lastAdminMessage = "You're the only site admin. Make someone else a site admin first, then delete your account.";
	const isAdmin = await db.prepare("SELECT 1 AS ok FROM user_roles WHERE user_id = ? AND role = 'site_admin'").bind(user.id).first();
	if (isAdmin && (await countSiteAdmins(db)) <= 1) throw apiError(409, lastAdminMessage);
	// Venue listings this account pays for are cancelled at Stripe first (503 if that can't happen).
	await cancelBillingForAccountDeletion(c, user.id);
	// Unpublished venues only this account manages go; other owned venues return to review.
	const venues = venueAccountDeletion(db, user.id);
	const now = Date.now();
	// Memberships stay (user_id becomes NULL, so the person is no longer recognised on other devices);
	// sessions, venue manager rows, venue claims and site roles cascade.
	try {
		await db.batch([
			// Atomic guard: if this account is (still) the only site admin, or organises a party after all,
			// insert a row that breaks role_audit's CHECK constraint, aborting and rolling back the batch.
			db.prepare(`INSERT INTO role_audit (id, action, role, created_at) SELECT ?, 'deletion_guard', 'site_admin', ?
				WHERE (EXISTS (SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'site_admin')
					AND (SELECT COUNT(*) FROM user_roles WHERE role = 'site_admin') <= 1)
				OR EXISTS (SELECT 1 FROM parties WHERE organiser_user_id = ?)`).bind(crypto.randomUUID(), now, user.id, user.id),
			// Only for a site admin; written before the delete (ON DELETE SET NULL then clears the ids).
			db.prepare(`INSERT INTO role_audit (id, action, role, actor_user_id, target_user_id, created_at)
				SELECT ?, 'account_deleted', 'site_admin', ?, ?, ? WHERE EXISTS (SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'site_admin')`)
				.bind(crypto.randomUUID(), user.id, user.id, now, user.id),
			...venues.statements,
			db.prepare("DELETE FROM magic_links WHERE email = ?").bind(user.email),
			db.prepare("DELETE FROM users WHERE id = ?").bind(user.id),
		]);
	} catch (error) {
		// Map only the guard's own failure to a friendly 409: re-check the guard condition explicitly;
		// any other error (including other CHECK failures) is rethrown.
		if (error instanceof Error && /CHECK constraint/i.test(error.message)) {
			const guard = await db.prepare(`SELECT
				EXISTS (SELECT 1 FROM parties WHERE organiser_user_id = ?) AS organises,
				(EXISTS (SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'site_admin')
					AND (SELECT COUNT(*) FROM user_roles WHERE role = 'site_admin') <= 1) AS last_admin`)
				.bind(user.id, user.id).first<{ organises: number; last_admin: number }>();
			if (guard?.organises) throw apiError(409, "You organise a party. Delete it first (Overview → Delete party), then delete your account.");
			if (guard?.last_admin) throw apiError(409, lastAdminMessage);
		}
		throw error;
	}
	clearSessionCookie(c);
	noStore(c);
	return c.json({ ok: true });
});
