/** Client shapes of the party API (mirror src/worker/lib/parties.ts DTOs). */

export interface Party {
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

export interface PartyMember {
	id: string;
	name: string;
}

/** GET /api/parties/:id */
export interface PartyResponse {
	party: Party;
	members: PartyMember[];
	me: PartyMember | null;
	isAdmin: boolean;
}

/** POST /api/parties */
export interface CreatePartyResponse {
	party: Party;
	adminToken: string;
	member: PartyMember;
}

/** Editable fields accepted by POST/PATCH /api/parties. */
export interface PartyDetailsInput {
	name?: string;
	eventDate?: string | null;
	startTime?: string | null;
	areaLabel?: string | null;
	areaLat?: number | null;
	areaLon?: number | null;
	budgetPerHeadPence?: number | null;
	currency?: string;
	notes?: string | null;
}
