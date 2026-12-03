/** Party persistence types and DTO mapping shared by the party routes and party features. */

export const MAX_PARTY_MEMBERS = 200;

/** A row of the `parties` table (see migrations/0005_parties.sql). */
export interface PartyRow {
	id: string;
	name: string;
	event_date: string | null;
	start_time: string | null;
	area_label: string | null;
	area_lat: number | null;
	area_lon: number | null;
	budget_per_head_pence: number | null;
	currency: string;
	notes: string | null;
	/** SHA-256 of the legacy organiser token. Parties with an organiser account store an unusable random value. */
	admin_token_hash: string;
	active_search_id: string | null;
	/** 0013: the organiser's account. NULL for legacy parties still run with the X-Party-Admin token. */
	organiser_user_id: string | null;
	created_at: number;
	updated_at: number;
}

/** A row of the `party_members` table. Later migrations may add columns (for example RSVP status). */
export interface PartyMemberRow {
	id: string;
	party_id: string;
	browser_id: string | null;
	name: string;
	created_at: number;
	/** 0012: 1 while a device-less row may be picked by "I'm <name>"; 0 once it has ever been claimed. */
	claimable?: 0 | 1;
	/** 0013: the member's account, when they signed in from this party (or created it). */
	user_id?: string | null;
}

/** Public party shape returned by the API. Never includes the admin token hash. */
export interface PartyDto {
	id: string;
	name: string;
	eventDate: string | null;
	startTime: string | null;
	areaLabel: string | null;
	areaLat: number | null;
	areaLon: number | null;
	budgetPerHeadPence: number | null;
	currency: string;
	notes: string | null;
	activeSearchId: string | null;
	createdAt: number;
	updatedAt: number;
}

/** Public member shape. Browser ids are private and never returned. */
export interface PartyMemberDto {
	id: string;
	name: string;
}

export const PARTY_COLUMNS = `id, name, event_date, start_time, area_label, area_lat, area_lon, budget_per_head_pence,
	currency, notes, admin_token_hash, active_search_id, organiser_user_id, created_at, updated_at`;

export function toPartyDto(row: PartyRow): PartyDto {
	return {
		id: row.id,
		name: row.name,
		eventDate: row.event_date,
		startTime: row.start_time,
		areaLabel: row.area_label,
		areaLat: row.area_lat,
		areaLon: row.area_lon,
		budgetPerHeadPence: row.budget_per_head_pence,
		currency: row.currency,
		notes: row.notes,
		activeSearchId: row.active_search_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function toMemberDto(row: Pick<PartyMemberRow, "id" | "name">): PartyMemberDto {
	return { id: row.id, name: row.name };
}

export async function loadParty(db: D1Database, partyId: string): Promise<PartyRow | undefined> {
	const row = await db.prepare(`SELECT ${PARTY_COLUMNS} FROM parties WHERE id = ?`).bind(partyId).first<PartyRow>();
	return row ?? undefined;
}

export const MAX_DEVICES_PER_MEMBER = 10;

/** SQL condition binding (party id, member id, member id): the member is part of a drawn Secret Santa. */
export const IN_DRAWN_SANTA_SQL = `EXISTS (SELECT 1 FROM santa_assignments sa WHERE sa.party_id = ?
	AND (sa.giver_member_id = ? OR sa.receiver_member_id = ?))`;

/** Feature data that blocks deleting (or, for the Secret Santa draw, unlinking) a member. */
export interface MemberBlockers {
	expenses: boolean;
	payments: boolean;
	santa: boolean;
}

export async function loadMemberBlockers(db: D1Database, partyId: string, memberId: string): Promise<MemberBlockers> {
	const row = await db.prepare(`
		SELECT
			(EXISTS (SELECT 1 FROM expenses e WHERE e.party_id = ? AND e.paid_by_member_id = ?)
				OR EXISTS (SELECT 1 FROM expense_shares s JOIN expenses e ON e.id = s.expense_id WHERE e.party_id = ? AND s.member_id = ?)) AS expenses,
			EXISTS (SELECT 1 FROM payments p WHERE p.party_id = ? AND (p.from_member_id = ? OR p.to_member_id = ?)) AS payments,
			${IN_DRAWN_SANTA_SQL} AS santa
	`).bind(partyId, memberId, partyId, memberId, partyId, memberId, memberId, partyId, memberId, memberId)
		.first<{ expenses: number; payments: number; santa: number }>();
	return { expenses: Boolean(row?.expenses), payments: Boolean(row?.payments), santa: Boolean(row?.santa) };
}

function joinList(items: readonly string[]): string {
	return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * A specific 409 message for a member who can't be removed (or unlinked), or `undefined` when nothing
 * blocks it. `self` words it in the second person ("You can't leave yet: …"); `byOrganiser` means the
 * caller can fix it themselves rather than asking the organiser.
 */
export function blockedRemovalMessage(
	blockers: MemberBlockers, { name, self, byOrganiser }: { name: string; self: boolean; byOrganiser: boolean },
): string | undefined {
	const reasons: string[] = [];
	const fixes: string[] = [];
	if (blockers.santa) {
		reasons.push(self ? "you’re in the drawn Secret Santa" : "they’re in the drawn Secret Santa");
		fixes.push("reset the draw");
	}
	if (blockers.expenses) {
		reasons.push(self ? "you’re part of budget expenses" : "they’re part of budget expenses");
		fixes.push(self && !byOrganiser ? "take you out of those expenses" : self ? "take yourself out of those expenses" : "take them out of those expenses");
	}
	if (blockers.payments) {
		reasons.push(self ? "you have recorded settle-up payments" : "they have recorded settle-up payments");
		fixes.push("delete those payments");
	}
	if (reasons.length === 0) return undefined;
	if (self && !byOrganiser) {
		const fix = fixes.length === 1 && blockers.santa ? "reset it" : joinList(fixes);
		return `You can’t leave yet: ${joinList(reasons)} — ask the organiser to ${fix}.`;
	}
	const fix = joinList(fixes);
	const lead = self ? "You can’t leave yet" : `${name} can’t be removed yet`;
	return `${lead}: ${joinList(reasons)}. ${fix.charAt(0).toUpperCase()}${fix.slice(1)} first.`;
}

/**
 * Detaches every device from a member (party_members.browser_id, member_devices and the linked account,
 * user_id) and takes them out
 * of an undrawn Secret Santa, atomically. Refuses (returns false) while the member is in a drawn Secret
 * Santa, so a drawn participant can't vanish and their match can't pass to whoever links the row next.
 * `reopen` (organiser only) makes the row claimable again and clears notes the member wrote
 * themselves; otherwise the row stays closed (claimable = 0). Returns false when nothing was unlinked
 * because of the draw or the member is missing; callers distinguish the two.
 */
export async function unlinkMemberDevices(
	db: D1Database, partyId: string, memberId: string, { reopen }: { reopen: boolean },
): Promise<boolean> {
	const notInDraw = `NOT ${IN_DRAWN_SANTA_SQL}`;
	const guard = [partyId, memberId, memberId];
	const [updated] = await db.batch([
		db.prepare(`
			UPDATE party_members SET browser_id = NULL, user_id = NULL, claimable = ?,
				dietary_notes = CASE WHEN ? = 1 AND dietary_notes_by_organiser = 0 THEN NULL ELSE dietary_notes END,
				accessibility_notes = CASE WHEN ? = 1 AND accessibility_notes_by_organiser = 0 THEN NULL ELSE accessibility_notes END
			WHERE id = ? AND party_id = ? AND ${notInDraw}
		`).bind(reopen ? 1 : 0, reopen ? 1 : 0, reopen ? 1 : 0, memberId, partyId, ...guard),
		db.prepare(`DELETE FROM member_devices WHERE member_id = ? AND party_id = ? AND ${notInDraw}`)
			.bind(memberId, partyId, ...guard),
		// Nobody can see a match without a device; whoever links the row next opts in again.
		db.prepare(`DELETE FROM santa_participants WHERE member_id = ? AND party_id = ? AND ${notInDraw}`)
			.bind(memberId, partyId, ...guard),
		// Pending sign-in links for this row can no longer link it (0013).
		db.prepare(`UPDATE magic_links SET member_id = NULL WHERE member_id = ? AND ${notInDraw}`)
			.bind(memberId, ...guard),
	]);
	return (updated.meta.changes ?? 0) > 0;
}
