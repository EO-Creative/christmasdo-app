/**
 * Passwordless sign-in. Mounted at /api/auth.
 *
 *   POST   /magic-link            { email, returnTo?, partyId?, memberId? } → 202 { ok, message } (always the
 *                                 same answer: never reveals whether an account exists)
 *   POST   /verify                { token } → { user, returnTo } and the session cookie
 *   GET    /me                    { user | null, parties: [...] } (organised and joined)
 *   PATCH  /me                    { displayName }
 *   DELETE /me                    delete the account (refused while it organises a party)
 *   POST   /sign-out              end this session
 *   POST   /sign-out-everywhere   end every session of this account
 *
 * An invitee attaches an email to their membership by requesting a link with `partyId` + `memberId`
 * (their own membership, resolved from this browser); verifying it links the membership to the
 * account, so any signed-in device is that member. See lib/auth.ts for tokens, cookies and sessions.
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { publicOrigin } from "../../shared/origin.ts";
import {
	MAGIC_LINK_TTL_MS, clearSessionCookie, generateToken, getSessionUser, isValidToken, normaliseEmail, requireUser,
	safeReturnTo, startSession, toUserDto,
} from "../lib/auth.ts";
import { signInEmail } from "../lib/auth-email.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { MailUnavailableError, sendMail } from "../lib/mailer.ts";
import { MAX_DEVICES_PER_MEMBER, MAX_PARTY_MEMBERS } from "../lib/parties.ts";
import { findMemberByBrowser, getBrowserId, getMember, hashToken, requireParty } from "../lib/party-auth.ts";
import { isValidUuid, optionalText } from "../lib/validation.ts";

export const authRoutes = new Hono<AppEnv>();

export const RATE_WINDOW_MS = 60 * 60 * 1000;
export const MAX_LINKS_PER_EMAIL = 5;
export const MAX_LINKS_PER_IP = 20;

export const MAGIC_LINK_SENT_MESSAGE = "Check your inbox: if that address can receive email, a sign-in link is on its way.";
const invalidLinkMessage = "This sign-in link has expired or has already been used. Request a new one and use the latest email.";

/**
 * Counts one request against `key` in the current hour and returns the new count. Atomic (upsert),
 * so concurrent requests can't both slip under the limit.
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
	if (body.partyId !== undefined && body.partyId !== null) {
		if (!isValidUuid(body.partyId)) throw apiError(400, "This party link is invalid.");
		const party = await requireParty(c, body.partyId.toLowerCase());
		partyId = party.id;
		partyName = party.name;
	}
	if (body.memberId !== undefined && body.memberId !== null) {
		if (!partyId) throw apiError(400, "Say which party the membership belongs to.");
		if (!isValidUuid(body.memberId)) throw apiError(400, "The member id is invalid.");
		// Only the caller's own membership (resolved from this browser / session) can be attached.
		const caller = await getMember(c, partyId);
		if (!caller || caller.id !== body.memberId.toLowerCase()) {
			throw apiError(403, "You can only add an email to your own place in this party.");
		}
		memberId = caller.id;
	}

	const now = Date.now();
	const windowStart = Math.floor(now / RATE_WINDOW_MS) * RATE_WINDOW_MS;
	// Only hashes are stored, never the raw IP or email. CF-Connecting-IP is always set in production;
	// without it (local tools) only the per-email limit applies.
	const ip = c.req.header("CF-Connecting-IP");
	if (ip && (await bumpRateLimit(db, `ip:${await hashToken(ip)}`, windowStart)) > MAX_LINKS_PER_IP) throw tooMany();
	if ((await bumpRateLimit(db, `email:${await hashToken(email)}`, windowStart)) > MAX_LINKS_PER_EMAIL) throw tooMany();

	const token = generateToken();
	await db.batch([
		db.prepare(`INSERT INTO magic_links (token_hash, email, purpose, party_id, member_id, return_to, created_at, expires_at)
			VALUES (?, ?, 'sign_in', ?, ?, ?, ?, ?)`)
			.bind(await hashToken(token), email, partyId, memberId, returnTo, now, now + MAGIC_LINK_TTL_MS),
		// Opportunistic clean-up of old rate-limit windows and spent or expired links.
		db.prepare("DELETE FROM auth_rate_limits WHERE window_start < ?").bind(windowStart - RATE_WINDOW_MS),
		db.prepare("DELETE FROM magic_links WHERE expires_at < ?").bind(now - 24 * 60 * 60 * 1000),
	]);

	const link = `${publicOrigin(c.req.url, { pinned: true })}/auth/verify?token=${token}`;
	try {
		// "rejected" (suppressed / refused recipient) is answered exactly like "sent".
		await sendMail(c.env, signInEmail({ to: email, link, partyName }));
	} catch (error) {
		if (error instanceof MailUnavailableError) {
			throw apiError(503, "We couldn’t send sign-in emails just now. Please try again in a few minutes.");
		}
		throw error;
	}
	noStore(c);
	return c.json({ ok: true, message: MAGIC_LINK_SENT_MESSAGE }, 202);
});

interface ConsumedLink {
	email: string;
	party_id: string | null;
	member_id: string | null;
	return_to: string | null;
}

/**
 * Links an invitee's membership (from the magic link) to the account. If the account already has a
 * membership in that party (merging is out of scope) the existing one is kept. Either way the verifying
 * browser, when it has no membership in the party yet, becomes a device of the account's member.
 */
async function linkMembership(db: D1Database, link: ConsumedLink, userId: string, browserId: string | undefined): Promise<void> {
	if (!link.party_id || !link.member_id) return;
	await db.prepare(`
		UPDATE party_members SET user_id = ?, claimable = 0
		WHERE id = ? AND party_id = ? AND (user_id IS NULL OR user_id = ?)
			AND NOT EXISTS (SELECT 1 FROM party_members o WHERE o.party_id = ? AND o.user_id = ? AND o.id <> ?)
	`).bind(userId, link.member_id, link.party_id, userId, link.party_id, userId, link.member_id).run();

	if (!browserId) return;
	const own = await db.prepare("SELECT id FROM party_members WHERE party_id = ? AND user_id = ?")
		.bind(link.party_id, userId).first<{ id: string }>();
	if (!own || (await findMemberByBrowser(db, link.party_id, browserId))) return;
	await db.prepare(`
		INSERT OR IGNORE INTO member_devices (member_id, party_id, browser_id, created_at)
		SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM member_devices WHERE member_id = ?) < ?
	`).bind(own.id, link.party_id, browserId, Date.now(), own.id, MAX_DEVICES_PER_MEMBER).run();
}

authRoutes.post("/verify", async (c) => {
	const db = requireDb(c);
	const body = await readJsonObject(c, { maxBytes: 1024, invalidMessage: "Send the sign-in token as JSON." });
	rejectUnknownKeys(body, ["token"]);
	if (!isValidToken(body.token)) throw apiError(400, invalidLinkMessage);
	const browserId = getBrowserId(c);
	const now = Date.now();

	// Single use, atomically: only one request can flip used_at.
	const link = await db.prepare(`
		UPDATE magic_links SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?
		RETURNING email, party_id, member_id, return_to
	`).bind(now, await hashToken(body.token), now).first<ConsumedLink>();
	if (!link) throw apiError(400, invalidLinkMessage);

	// "An invite can create a user record": the account is created on first sign-in.
	const user = await db.prepare(`
		INSERT INTO users (id, email, display_name, created_at, last_login_at) VALUES (?, ?, NULL, ?, ?)
		ON CONFLICT (email) DO UPDATE SET last_login_at = excluded.last_login_at
		RETURNING id, email, display_name
	`).bind(crypto.randomUUID(), link.email, now, now).first<{ id: string; email: string; display_name: string | null }>();
	if (!user) throw apiError(503, "Could not sign you in. Please try again.");

	await linkMembership(db, link, user.id, browserId);

	// Replace any session this browser already had, then start a fresh one.
	const previous = await getSessionUser(c);
	if (previous) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(previous.session_hash).run();
	await startSession(c, db, user);
	await db.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now).run();

	noStore(c);
	return c.json({ user: toUserDto(user), returnTo: link.return_to });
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

authRoutes.post("/sign-out", async (c) => {
	const user = await getSessionUser(c);
	if (user) await requireDb(c).prepare("DELETE FROM sessions WHERE token_hash = ?").bind(user.session_hash).run();
	clearSessionCookie(c);
	noStore(c);
	return c.json({ ok: true });
});

authRoutes.post("/sign-out-everywhere", async (c) => {
	const user = await requireUser(c);
	await requireDb(c).prepare("DELETE FROM sessions WHERE user_id = ?").bind(user.id).run();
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
	// Memberships stay (user_id becomes NULL, so the person is no longer recognised on other devices);
	// sessions cascade.
	await db.batch([
		db.prepare("DELETE FROM magic_links WHERE email = ?").bind(user.email),
		db.prepare("DELETE FROM users WHERE id = ? AND NOT EXISTS (SELECT 1 FROM parties WHERE organiser_user_id = ?)").bind(user.id, user.id),
	]);
	clearSessionCookie(c);
	noStore(c);
	return c.json({ ok: true });
});
