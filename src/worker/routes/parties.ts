/**
 * Parties and party membership. Mounted at /api/parties.
 *
 *   POST   /api/parties                          signed in: create; the account becomes the organiser
 *   GET    /api/parties/:partyId                 party, members, me, isAdmin, organiserSecured
 *   PATCH  /api/parties/:partyId                 organiser-only partial update
 *   DELETE /api/parties/:partyId                 organiser: delete the party and everything in it
 *   POST   /api/parties/:partyId/claim-organiser signed in + legacy admin token: secure a legacy party
 *                                                with this account (the old organiser link stops working)
 *   POST   /api/parties/:partyId/members         join / rename (idempotent per browser)
 *   POST   /api/parties/:partyId/members/:memberId/devices  organiser: link this browser to a member
 *   DELETE /api/parties/:partyId/members/:memberId  organiser, or the member themselves
 */
import { Hono } from "hono";
import type { AppEnv } from "../types.ts";
import { apiError, noStore, readJsonObject, rejectUnknownKeys, requireDb } from "../lib/http.ts";
import { getSessionUser, requireUser } from "../lib/auth.ts";
import { onAppSql } from "../lib/members.ts";
import {
	findMemberByBrowser, findMemberByUser, generateAdminToken, getBrowserId, getMember, hasLegacyAdminToken, hashToken, isAdmin,
	requireAdmin, requireBrowserId, requireParty,
} from "../lib/party-auth.ts";
import {
	MAX_DEVICES_PER_MEMBER, MAX_PARTY_MEMBERS, PARTY_COLUMNS, blockedRemovalMessage, loadMemberBlockers, toMemberDto,
	toPartyDto, unlinkMemberDevices, type PartyMemberRow, type PartyRow,
} from "../lib/parties.ts";
import {
	isLatitude, isLongitude, isValidIsoDate, isValidTime, isValidUuid, optionalText, requiredText,
} from "../lib/validation.ts";

export const partyRoutes = new Hono<AppEnv>();

export const MAX_BUDGET_PER_HEAD_PENCE = 1_000_000;

/** Editable party columns. */
type PartyDetails = Pick<PartyRow,
	"name" | "event_date" | "start_time" | "area_label" | "area_lat" | "area_lon" | "budget_per_head_pence" | "currency" | "notes">;

/** JSON field → column + parser. Parsers throw a 400 `{ error }` for invalid input. */
const detailFields: { [Key in keyof PartyDetails]: { field: string; parse: (value: unknown) => PartyDetails[Key] } } = {
	name: { field: "name", parse: (value) => requiredText(value, "Party name", { max: 100 }) },
	event_date: {
		field: "eventDate",
		parse: (value) => {
			if (value === undefined || value === null || value === "") return null;
			if (!isValidIsoDate(value)) throw apiError(400, "Choose a valid party date (YYYY-MM-DD).");
			return value;
		},
	},
	start_time: {
		field: "startTime",
		parse: (value) => {
			if (value === undefined || value === null || value === "") return null;
			if (!isValidTime(value)) throw apiError(400, "Choose a valid start time (HH:MM, 24-hour).");
			return value;
		},
	},
	area_label: { field: "areaLabel", parse: (value) => optionalText(value, "Area", { max: 200 }) },
	area_lat: {
		field: "areaLat",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (!isLatitude(value)) throw apiError(400, "The area has an invalid latitude.");
			return value;
		},
	},
	area_lon: {
		field: "areaLon",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (!isLongitude(value)) throw apiError(400, "The area has an invalid longitude.");
			return value;
		},
	},
	budget_per_head_pence: {
		field: "budgetPerHeadPence",
		parse: (value) => {
			if (value === undefined || value === null) return null;
			if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_BUDGET_PER_HEAD_PENCE) {
				throw apiError(400, "Budget per head must be a whole number of pence between 0 and 1,000,000.");
			}
			return value;
		},
	},
	currency: {
		field: "currency",
		parse: (value) => {
			if (value === undefined || value === null) return "GBP";
			if (typeof value !== "string" || !/^[A-Z]{3}$/.test(value)) throw apiError(400, "Currency must be a three-letter ISO code such as GBP.");
			return value;
		},
	},
	notes: { field: "notes", parse: (value) => optionalText(value, "Notes", { max: 1000, multiline: true }) },
};
const detailColumns = Object.keys(detailFields) as (keyof PartyDetails)[];
const detailFieldNames = detailColumns.map((column) => detailFields[column].field);

function parseDetail<Key extends keyof PartyDetails>(column: Key, body: Record<string, unknown>): PartyDetails[Key] {
	return detailFields[column].parse(body[detailFields[column].field]);
}

/** Cross-field rules, checked on the final (merged) state. */
function assertCoherentDetails(details: PartyDetails): void {
	if ((details.area_lat === null) !== (details.area_lon === null)) {
		throw apiError(400, "Provide both latitude and longitude for the area, or neither.");
	}
	if (details.area_lat !== null && details.area_label === null) {
		throw apiError(400, "An area with coordinates also needs a name.");
	}
}

type ListedMember = Pick<PartyMemberRow, "id" | "name"> & { on_app: number; has_account: number };

async function listMembers(db: D1Database, partyId: string): Promise<ListedMember[]> {
	const { results } = await db.prepare(
		`SELECT m.id, m.name, ${onAppSql("m")} AS on_app, m.user_id IS NOT NULL AS has_account FROM party_members m
		WHERE m.party_id = ? ORDER BY m.created_at ASC, m.rowid ASC LIMIT ?`,
	).bind(partyId, MAX_PARTY_MEMBERS).all<ListedMember>();
	return results;
}

/**
 * The device-less row (organiser-added, or unlinked) whose name matches, ignoring case. Joining by name
 * must not create a second "Jo Bloggs" next to it.
 */
async function findDevicelessNamesake(
	db: D1Database, partyId: string, name: string, exceptId?: string,
): Promise<{ name: string; claimable: number } | undefined> {
	const row = await db.prepare(`
		SELECT m.name, m.claimable FROM party_members m
		WHERE m.party_id = ? AND m.name = ? COLLATE NOCASE AND m.id IS NOT ? AND NOT ${onAppSql("m")}
		LIMIT 1
	`).bind(partyId, name, exceptId ?? null).first<{ name: string; claimable: number }>();
	return row ?? undefined;
}

function namesakeMessage(namesake: { name: string; claimable: number }): string {
	return namesake.claimable === 1
		? `${namesake.name} is already on the guest list — tap “I’m ${namesake.name}” above (or use a different name).`
		: `${namesake.name} is already on the guest list — ask the organiser to link this device to that name (or use a different name).`;
}

partyRoutes.post("/", async (c) => {
	const db = requireDb(c);
	const user = await requireUser(c, "Sign in to create a party: organisers need an account so only you can change it.");
	const browserId = requireBrowserId(c);
	const body = await readJsonObject(c, { invalidMessage: "Party details must be valid JSON." });
	rejectUnknownKeys(body, [...detailFieldNames, "organiserName"]);

	const details = Object.fromEntries(detailColumns.map((column) => [column, parseDetail(column, body)])) as PartyDetails;
	assertCoherentDetails(details);
	const organiserName = requiredText(body.organiserName, "Your name", { max: 60 });

	const now = Date.now();
	const party: PartyRow = {
		id: crypto.randomUUID(),
		...details,
		// Organiser rights come from the account. The NOT NULL legacy column gets the hash of a random
		// token nobody ever sees, so no X-Party-Admin token can match it.
		admin_token_hash: await hashToken(generateAdminToken()),
		active_search_id: null,
		organiser_user_id: user.id,
		created_at: now,
		updated_at: now,
	};
	const member: PartyMemberRow = {
		id: crypto.randomUUID(), party_id: party.id, browser_id: browserId, name: organiserName, created_at: now, user_id: user.id,
	};

	try {
		await db.batch([
			db.prepare(`INSERT INTO parties (id, name, event_date, start_time, area_label, area_lat, area_lon,
				budget_per_head_pence, currency, notes, admin_token_hash, active_search_id, organiser_user_id, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`).bind(
				party.id, party.name, party.event_date, party.start_time, party.area_label, party.area_lat, party.area_lon,
				party.budget_per_head_pence, party.currency, party.notes, party.admin_token_hash, party.organiser_user_id,
				party.created_at, party.updated_at,
			),
			db.prepare("INSERT INTO party_members (id, party_id, browser_id, user_id, name, created_at) VALUES (?, ?, ?, ?, ?, ?)")
				.bind(member.id, member.party_id, member.browser_id, member.user_id, member.name, member.created_at),
		]);
	} catch {
		throw apiError(503, "Could not create the party. Please try again.");
	}
	noStore(c);
	return c.json({ party: toPartyDto(party), member: toMemberDto(member) }, 201);
});

partyRoutes.get("/:partyId", async (c) => {
	const party = await requireParty(c, c.req.param("partyId"));
	const [members, me, admin, user] = await Promise.all([
		listMembers(requireDb(c), party.id),
		getMember(c, party.id),
		isAdmin(c, party),
		getSessionUser(c),
	]);
	// Signed in, but this browser itself joined as someone else: tell the caller (only them) so the page
	// can ask which person they are before anything is written.
	const browserId = getBrowserId(c);
	const browserRow = user && me && browserId ? await findMemberByBrowser(requireDb(c), party.id, browserId) : undefined;
	const browserMember = browserRow && browserRow.id !== me?.id ? toMemberDto(browserRow) : null;
	noStore(c);
	return c.json({
		party: toPartyDto(party),
		// onApp: false for organiser-added (or unlinked) names nobody has picked up on a device yet.
		// hasAccount (never the email itself) only for the organiser; everyone else sees it for `me` only.
		members: members.map((member) => ({
			...toMemberDto(member), onApp: member.on_app === 1, ...(admin ? { hasAccount: member.has_account === 1 } : {}),
		})),
		me: me ? { ...toMemberDto(me), hasAccount: Boolean(me.user_id) } : null,
		isAdmin: admin,
		// True once an organiser account runs the party (organiser links no longer apply).
		organiserSecured: party.organiser_user_id !== null,
		browserMember,
	});
});

/** Organiser: deletes the party. Every feature table cascades from parties (or party_members). */
partyRoutes.delete("/:partyId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId"));
	// The party's venue searches go too (their prompts and areas are party data); shortlists and votes
	// cascade from searches.
	await db.batch([
		db.prepare("DELETE FROM searches WHERE party_id = ?").bind(party.id),
		db.prepare("DELETE FROM parties WHERE id = ?").bind(party.id),
	]);
	noStore(c);
	return c.json({ ok: true });
});

/**
 * Secures a legacy party (organiser_user_id NULL) with the signed-in account. Requires the legacy
 * admin token; rotates it to an unusable value so the old organiser link stops working, and links the
 * caller's membership (this browser's, unless it belongs to another account) to the account.
 */
partyRoutes.post("/:partyId/claim-organiser", async (c) => {
	const db = requireDb(c);
	const user = await requireUser(c, "Sign in to secure this party with your account.");
	const party = await requireParty(c, c.req.param("partyId"));
	if (party.organiser_user_id === user.id) {
		noStore(c);
		return c.json({ party: toPartyDto(party), organiserSecured: true });
	}
	if (party.organiser_user_id) throw apiError(409, "This party is already secured by its organiser’s account.");
	if (!(await hasLegacyAdminToken(c, party))) {
		throw apiError(403, "Only the organiser can do that. Open the organiser link on this device first.");
	}

	let memberId: string | undefined;
	if (!(await findMemberByUser(db, party.id, user.id))) {
		const browserId = getBrowserId(c);
		const byBrowser = browserId ? await findMemberByBrowser(db, party.id, browserId) : undefined;
		if (byBrowser && !byBrowser.user_id) memberId = byBrowser.id;
	}
	const statements = [
		db.prepare(`UPDATE parties SET organiser_user_id = ?, admin_token_hash = ?, updated_at = ?
			WHERE id = ? AND organiser_user_id IS NULL AND admin_token_hash = ? RETURNING ${PARTY_COLUMNS}`)
			.bind(user.id, await hashToken(generateAdminToken()), Date.now(), party.id, party.admin_token_hash),
	];
	if (memberId) {
		statements.push(db.prepare(`UPDATE party_members SET user_id = ? WHERE id = ? AND party_id = ? AND user_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM party_members o WHERE o.party_id = ? AND o.user_id = ?)
			AND EXISTS (SELECT 1 FROM parties WHERE id = ? AND organiser_user_id = ?)`)
			.bind(user.id, memberId, party.id, party.id, user.id, party.id, user.id));
	}
	const [claimed] = await db.batch<PartyRow>(statements);
	const updated = claimed.results[0];
	if (!updated) throw apiError(409, "This party was just secured by someone else. Reload to see who runs it.");
	noStore(c);
	return c.json({ party: toPartyDto(updated), organiserSecured: true });
});

partyRoutes.patch("/:partyId", async (c) => {
	const db = requireDb(c);
	const party = await requireAdmin(c, c.req.param("partyId"));
	const body = await readJsonObject(c, { invalidMessage: "Party details must be valid JSON." });
	rejectUnknownKeys(body, [...detailFieldNames, "activeSearchId"]);

	const changed = detailColumns.filter((column) => body[detailFields[column].field] !== undefined);
	const updates: Partial<PartyDetails> = {};
	for (const column of changed) Object.assign(updates, { [column]: parseDetail(column, body) });
	const merged: PartyDetails = { ...party, ...updates };
	assertCoherentDetails(merged);

	const assignments: string[] = changed.map((column) => `${column} = ?`);
	const values: (string | number | null)[] = changed.map((column) => merged[column]);
	if (body.activeSearchId !== undefined) {
		if (body.activeSearchId !== null) {
			if (!isValidUuid(body.activeSearchId)) throw apiError(400, "The venue search id is invalid.");
			const linked = await db.prepare("SELECT id FROM searches WHERE id = ? AND party_id = ?")
				.bind(body.activeSearchId, party.id).first();
			if (!linked) throw apiError(404, "That venue search does not belong to this party.");
		}
		assignments.push("active_search_id = ?");
		values.push(body.activeSearchId);
	}
	if (assignments.length === 0) throw apiError(400, "Nothing to update.");

	const now = Date.now();
	const updated = await db.prepare(
		// Column names come from the fixed detailFields table above, never from the request.
		`UPDATE parties SET ${assignments.join(", ")}, updated_at = ? WHERE id = ? RETURNING *`,
	).bind(...values, now, party.id).first<PartyRow>();
	if (!updated) throw apiError(404, "This party could not be found.");
	noStore(c);
	return c.json({ party: toPartyDto(updated) });
});

partyRoutes.post("/:partyId/members", async (c) => {
	const db = requireDb(c);
	const browserId = requireBrowserId(c);
	const party = await requireParty(c, c.req.param("partyId"));
	const body = await readJsonObject(c, { maxBytes: 2048, invalidMessage: "Your name must be sent as JSON." });
	rejectUnknownKeys(body, ["name"]);
	const name = requiredText(body.name, "Your name", { max: 60 });

	const user = await getSessionUser(c);
	const existing = await getMember(c, party.id);
	const namesake = await findDevicelessNamesake(db, party.id, name, existing?.id);
	if (namesake) throw apiError(409, namesakeMessage(namesake));
	// Someone with an account already uses this name here: they should sign in rather than join twice.
	const accountNamesake = await db.prepare(`SELECT name FROM party_members
		WHERE party_id = ? AND name = ? COLLATE NOCASE AND user_id IS NOT NULL AND id IS NOT ? LIMIT 1`)
		.bind(party.id, name, existing?.id ?? null).first<string>("name");
	if (accountNamesake) {
		throw apiError(409, `${accountNamesake} is already in this party with an account. If that’s you, sign in to continue as ${accountNamesake}; otherwise use a different name.`);
	}

	if (existing) {
		// Rename (works for any of the member's devices). Never links the account: that is an explicit
		// step (POST /members/me/link-account), so a session someone else started on this browser can't
		// quietly take over the membership.
		const renamed = await db.prepare("UPDATE party_members SET name = ? WHERE id = ? AND party_id = ? RETURNING id, name")
			.bind(name, existing.id, party.id).first<Pick<PartyMemberRow, "id" | "name">>();
		if (!renamed) throw apiError(404, "You are no longer part of this party.");
		noStore(c);
		return c.json({ member: toMemberDto(renamed) }, 200);
	}

	// Signed in on a browser that already belongs to someone else's account in this party: join as an
	// account-only member (no browser), so the other person's row is never touched.
	const memberBrowser = user && (await findMemberByBrowser(db, party.id, browserId)) ? null : browserId;
	const newId = crypto.randomUUID();
	// Insert (respecting the member cap and device-less namesakes) or, if this browser joined
	// concurrently, rename that membership, atomically.
	let member: Pick<PartyMemberRow, "id" | "name"> | null;
	try {
		member = await db.prepare(`
			INSERT INTO party_members (id, party_id, browser_id, user_id, name, created_at, claimable)
			SELECT ?, ?, ?, ?, ?, ?, 0
			WHERE ((SELECT COUNT(*) FROM party_members WHERE party_id = ?) < ?
					OR EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND browser_id = ?))
				AND NOT EXISTS (SELECT 1 FROM member_devices WHERE party_id = ? AND browser_id = ?)
				AND NOT EXISTS (SELECT 1 FROM party_members m WHERE m.party_id = ? AND m.name = ? COLLATE NOCASE AND NOT ${onAppSql("m")})
			ON CONFLICT (party_id, browser_id) DO UPDATE SET name = excluded.name
			RETURNING id, name
		`).bind(
			newId, party.id, memberBrowser, user?.id ?? null, name, Date.now(), party.id, MAX_PARTY_MEMBERS, party.id, memberBrowser,
			party.id, memberBrowser, party.id, name,
		).first<Pick<PartyMemberRow, "id" | "name">>();
	} catch (error) {
		// UNIQUE (party_id, user_id): this account joined concurrently from another device.
		if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) throw apiError(409, "You have already joined this party.");
		throw error;
	}
	if (!member) {
		const raced = await findDevicelessNamesake(db, party.id, name);
		if (raced) throw apiError(409, namesakeMessage(raced));
		if (await getMember(c, party.id)) throw apiError(409, "You have already joined this party on this device.");
		throw apiError(409, `This party is full (${MAX_PARTY_MEMBERS} people).`);
	}
	noStore(c);
	return c.json({ member: toMemberDto(member) }, member.id === newId ? 201 : 200);
});

/**
 * Signed in: links the membership this browser already has (joined before signing in) to the account,
 * so every signed-in device is that member. Only for a row with no account yet, and only when the
 * account has no other membership in the party. Never automatic: the "Link to my account" button.
 */
partyRoutes.post("/:partyId/members/me/link-account", async (c) => {
	const db = requireDb(c);
	const user = await requireUser(c);
	const browserId = requireBrowserId(c);
	const party = await requireParty(c, c.req.param("partyId"));
	if (await findMemberByUser(db, party.id, user.id)) throw apiError(409, "Your account already has a place in this party.");
	const member = await findMemberByBrowser(db, party.id, browserId);
	if (!member) throw apiError(403, "Join this party first.");
	if (member.user_id) throw apiError(409, "This place in the party already belongs to an account.");
	const linked = await db.prepare(`
		UPDATE party_members SET user_id = ? WHERE id = ? AND party_id = ? AND user_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM party_members o WHERE o.party_id = ? AND o.user_id = ?)
		RETURNING id, name
	`).bind(user.id, member.id, party.id, party.id, user.id).first<Pick<PartyMemberRow, "id" | "name">>();
	if (!linked) throw apiError(409, "Could not link your account. Reload and try again.");
	noStore(c);
	return c.json({ member: { ...toMemberDto(linked), hasAccount: true } });
});

/**
 * Organiser only: link the calling browser to an existing member as an extra device, e.g. the
 * organiser opening their organiser link on a phone (`#admin=<token>&member=<id>`), so they are the
 * same person on both devices instead of a duplicate member. A device-less row is linked as its first
 * device (and is no longer claimable).
 */
partyRoutes.post("/:partyId/members/:memberId/devices", async (c) => {
	const db = requireDb(c);
	const browserId = requireBrowserId(c);
	const party = await requireAdmin(c, c.req.param("partyId"));
	const memberId = c.req.param("memberId");
	if (!isValidUuid(memberId)) throw apiError(400, "The member id is invalid.");
	const target = await db.prepare("SELECT id, name, browser_id FROM party_members WHERE id = ? AND party_id = ?")
		.bind(memberId, party.id).first<Pick<PartyMemberRow, "id" | "name" | "browser_id">>();
	if (!target) throw apiError(404, "That person is not part of this party.");

	const current = await getMember(c, party.id);
	if (current) {
		if (current.id === target.id) {
			noStore(c);
			return c.json({ member: toMemberDto(current) });
		}
		throw apiError(409, `This device is already in the party as ${current.name}. Leave first to link it to someone else.`);
	}

	const browserFree = `NOT EXISTS (SELECT 1 FROM party_members WHERE party_id = ? AND browser_id = ?)
		AND NOT EXISTS (SELECT 1 FROM member_devices WHERE party_id = ? AND browser_id = ?)`;
	let linked: boolean;
	try {
		if (target.browser_id === null) {
			const result = await db.prepare(`
				UPDATE party_members SET browser_id = ?, claimable = 0
				WHERE id = ? AND party_id = ? AND browser_id IS NULL AND ${browserFree}
			`).bind(browserId, target.id, party.id, party.id, browserId, party.id, browserId).run();
			linked = result.meta.changes > 0;
		} else {
			const result = await db.prepare(`
				INSERT INTO member_devices (member_id, party_id, browser_id, created_at)
				SELECT ?, ?, ?, ?
				WHERE (SELECT COUNT(*) FROM member_devices WHERE member_id = ?) < ? AND ${browserFree}
			`).bind(target.id, party.id, browserId, Date.now(), target.id, MAX_DEVICES_PER_MEMBER, party.id, browserId, party.id, browserId).run();
			if (result.meta.changes === 0) {
				const devices = await db.prepare("SELECT COUNT(*) AS n FROM member_devices WHERE member_id = ?").bind(target.id).first<number>("n");
				if ((devices ?? 0) >= MAX_DEVICES_PER_MEMBER) throw apiError(409, `${target.name} already has ${MAX_DEVICES_PER_MEMBER} devices linked.`);
			}
			linked = result.meta.changes > 0;
		}
	} catch (error) {
		if (error instanceof Error && /UNIQUE constraint failed/i.test(error.message)) linked = false;
		else throw error;
	}
	if (!linked) throw apiError(409, "Could not link this device (it may have just joined the party). Reload and try again.");
	noStore(c);
	return c.json({ member: toMemberDto(target) }, 201);
});

partyRoutes.delete("/:partyId/members/:memberId", async (c) => {
	const db = requireDb(c);
	const party = await requireParty(c, c.req.param("partyId"));
	const memberId = c.req.param("memberId");
	if (!isValidUuid(memberId)) throw apiError(400, "The member id is invalid.");
	const target = await db.prepare("SELECT id, name, added_by_organiser FROM party_members WHERE id = ? AND party_id = ?")
		.bind(memberId, party.id).first<Pick<PartyMemberRow, "id" | "name"> & { added_by_organiser: number }>();
	if (!target) throw apiError(404, "That person is not part of this party.");

	const [admin, caller] = await Promise.all([isAdmin(c, party), getMember(c, party.id)]);
	const self = caller?.id === target.id;
	if (!admin && !self) throw apiError(403, "Only the organiser can remove other people.");
	const wording = { name: target.name, self, byOrganiser: admin };

	if (!admin && target.added_by_organiser === 1) {
		// Guests & RSVP (0006): leaving a row the organiser added (and this device claimed) only unlinks
		// the member's devices, so the organiser's entry survives a mistaken or malicious claim. The row
		// stays closed (claimable = 0, 0012): nobody else can pick it up and inherit this person's RSVP,
		// notes, budget or Secret Santa match unless the organiser re-opens it. Blocked while the
		// member is in a drawn Secret Santa.
		if (!(await unlinkMemberDevices(db, party.id, target.id, { reopen: false }))) {
			const blockers = await loadMemberBlockers(db, party.id, target.id);
			throw apiError(409, blockedRemovalMessage({ expenses: false, payments: false, santa: blockers.santa }, wording)
				?? "Could not leave the party. Please try again.");
		}
		return c.json({ ok: true });
	}

	// Name the specific blockers up front; the FK failure below stays as a race-safe fallback.
	const blocked = blockedRemovalMessage(await loadMemberBlockers(db, party.id, target.id), wording);
	if (blocked) throw apiError(409, blocked);
	try {
		await db.prepare("DELETE FROM party_members WHERE id = ? AND party_id = ?").bind(target.id, party.id).run();
	} catch (error) {
		// Feature tables (budget expenses/payments, Secret Santa draws) use NO ACTION foreign keys that block removal.
		if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
			throw apiError(409, self
				? "You can’t leave yet: you’re still part of budget expenses or payments, or a drawn Secret Santa. Ask the organiser to sort those out first."
				: `${target.name} can’t be removed yet: they’re still part of budget expenses or payments, or a drawn Secret Santa. Take them out of those expenses and payments (or reset the draw) first.`);
		}
		throw error;
	}
	return c.json({ ok: true });
});
