/** Client calls for /api/business and /api/admin (src/worker/routes/business.ts, admin.ts). */
import type { ManagedVenueDto, VenueClaimDto, VenueProfileFields } from "../../shared/venue-profile.ts";
import { requestJson } from "../lib/api";

export type { ManagedVenueDto, VenueClaimDto } from "../../shared/venue-profile.ts";

function jsonInit(method: string, json?: unknown): RequestInit {
	return {
		method,
		credentials: "same-origin",
		cache: "no-store",
		...(json !== undefined ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) } : {}),
	};
}

export interface BusinessMe {
	venues: ManagedVenueDto[];
	claims: VenueClaimDto[];
	isSiteAdmin: boolean;
}

export const fetchBusinessMe = () => requestJson<BusinessMe>("/api/business/me", jsonInit("GET"));

export const lookupPlace = (placeId: string, sourceKey: string) =>
	requestJson<{ place: { name: string; address: string | null; sourceKey: string } }>(
		`/api/business/places/${encodeURIComponent(placeId)}?sourceKey=${encodeURIComponent(sourceKey)}`, jsonInit("GET"));

export const claimVenue = (body: { sourceKey: string; placeId: string; note?: string }) =>
	requestJson<{ claim: VenueClaimDto; venue: ManagedVenueDto | null }>("/api/business/claims", jsonInit("POST", body));

export type NewVenueBody = Partial<VenueProfileFields> & Pick<VenueProfileFields, "name" | "venueType" | "category"> & { lat: number; lon: number; address: string };

export const createVenue = (body: NewVenueBody) =>
	requestJson<{ venue: ManagedVenueDto }>("/api/business/venues", jsonInit("POST", body));

export const fetchManagedVenue = (venueId: string) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/business/venues/${encodeURIComponent(venueId)}`, jsonInit("GET"));

export const updateVenue = (venueId: string, body: Partial<VenueProfileFields>) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/business/venues/${encodeURIComponent(venueId)}`, jsonInit("PATCH", body));

export const resubmitVenue = (venueId: string) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/business/venues/${encodeURIComponent(venueId)}/submit`, jsonInit("POST"));

/* ----- Site admins ----- */

export interface AdminClaim {
	id: string;
	createdAt: number;
	claimant: { email: string; displayName: string | null };
	method: string;
	note: string | null;
	venueHasOwner: boolean;
	venue: ManagedVenueDto;
}

export interface AdminQueue {
	claims: AdminClaim[];
	venues: { creatorEmail: string | null; venue: ManagedVenueDto }[];
}

export interface SiteAdmin {
	userId: string;
	email: string;
	displayName: string | null;
	grantedAt: number;
	grantedByEmail: string | null;
}

export interface RoleAuditEntry {
	id: string;
	action: "grant" | "revoke" | "account_deleted";
	role: string;
	createdAt: number;
	actorEmail: string | null;
	targetEmail: string | null;
}

export const fetchAdminQueue = () => requestJson<AdminQueue>("/api/admin/queue", jsonInit("GET"));
export const fetchAdminVenues = (q: string) =>
	requestJson<{ venues: { ownerEmail: string | null; venue: ManagedVenueDto }[] }>(`/api/admin/venues?q=${encodeURIComponent(q)}`, jsonInit("GET"));
export const decideClaim = (claimId: string, decision: "approve" | "reject", options: { transferOwnership?: boolean; overrideLimit?: boolean } = {}) =>
	requestJson(`/api/admin/claims/${claimId}/decision`, jsonInit("POST", {
		decision,
		...(options.transferOwnership ? { transferOwnership: true } : {}),
		...(options.overrideLimit ? { overrideLimit: true } : {}),
	}));
export const assignVenueOwner = (venueId: string, email: string, overrideLimit = false) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/owner`, jsonInit("POST", { email, ...(overrideLimit ? { overrideLimit } : {}) }));
export const reviewVenue = (venueId: string, decision: "approve" | "reject") =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/review`, jsonInit("POST", { decision }));
export const compVenue = (venueId: string, comped: boolean) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/comp`, jsonInit("POST", { comped }));
export const fetchSiteAdmins = () => requestJson<{ admins: SiteAdmin[]; audit: RoleAuditEntry[] }>("/api/admin/site-admins", jsonInit("GET"));
export const grantSiteAdmin = (email: string) => requestJson("/api/admin/site-admins", jsonInit("POST", { email }));
export const revokeSiteAdmin = (userId: string) => requestJson(`/api/admin/site-admins/${userId}`, jsonInit("DELETE"));
