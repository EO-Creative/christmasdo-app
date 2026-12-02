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
	admin_token_hash: string;
	active_search_id: string | null;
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
	currency, notes, admin_token_hash, active_search_id, created_at, updated_at`;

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
