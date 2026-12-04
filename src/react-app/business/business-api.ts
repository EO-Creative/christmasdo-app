/** Client calls for /api/business and /api/admin (src/worker/routes/business.ts, admin.ts). */
import type { AdminVenueBillingDto, BillingOverviewDto, CheckoutSyncStatus } from "../../shared/venue-billing.ts";
import type { ManagedVenueDto, VenueClaimDto, VenueProfileFields } from "../../shared/venue-profile.ts";
import { ApiRequestError, requestJson } from "../lib/api";

export type { ManagedVenueDto, VenueClaimDto } from "../../shared/venue-profile.ts";
export type { AdminVenueBillingDto, BillingOverviewDto, CheckoutSyncStatus, VenueSubscriptionDto } from "../../shared/venue-billing.ts";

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

/* ----- Billing (src/worker/routes/billing.ts) ----- */

export const fetchBilling = () => requestJson<BillingOverviewDto>("/api/billing", jsonInit("GET"));
/** The Stripe Checkout URL for a venue's listing (the caller redirects to it). */
export const startListingCheckout = (venueId: string) =>
	requestJson<{ url: string }>(`/api/billing/venues/${encodeURIComponent(venueId)}/checkout`, jsonInit("POST"));
export const syncCheckout = (sessionId: string) =>
	requestJson<{ status: CheckoutSyncStatus }>("/api/billing/checkouts/sync", jsonInit("POST", { sessionId }));
/** The Stripe Billing Portal URL; returns to the venue's editor when `venueId` is given. */
export const openBillingPortal = (venueId?: string) =>
	requestJson<{ url: string }>("/api/billing/portal", jsonInit("POST", venueId ? { venueId } : {}));

/* ----- Site admins ----- */

export interface AdminVenue {
	ownerEmail: string | null;
	/** The venue's current Stripe subscription, else its latest (null: never subscribed). */
	billing: AdminVenueBillingDto | null;
	venue: ManagedVenueDto;
}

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
	requestJson<{ venues: AdminVenue[] }>(`/api/admin/venues?q=${encodeURIComponent(q)}`, jsonInit("GET"));
export const decideClaim = (claimId: string, decision: "approve" | "reject", options: { transferOwnership?: boolean; overrideLimit?: boolean } = {}) =>
	requestJson(`/api/admin/claims/${claimId}/decision`, jsonInit("POST", {
		decision,
		...(options.transferOwnership ? { transferOwnership: true } : {}),
		...(options.overrideLimit ? { overrideLimit: true } : {}),
	}));
export const assignVenueOwner = (venueId: string, email: string, overrideLimit = false) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/owner`, jsonInit("POST", { email, ...(overrideLimit ? { overrideLimit } : {}) }));
/**
 * Runs an admin change that may stop a paying venue's subscription renewing: the server answers 409
 * naming the payer until confirmed, so the admin is asked and, on OK, it runs again with
 * `cancelSubscription: true`. Cancelling the prompt rejects with that message.
 */
async function withBillingConfirmation<T>(run: (cancelSubscription: boolean) => Promise<T>): Promise<T> {
	try {
		return await run(false);
	} catch (caught) {
		if (!(caught instanceof ApiRequestError) || caught.status !== 409 || !/Confirm to go ahead/.test(caught.message)) throw caught;
		if (!window.confirm(caught.message)) throw new ApiRequestError("Nothing changed.", 409);
		return run(true);
	}
}

export const reviewVenue = (venueId: string, decision: "approve" | "reject") => withBillingConfirmation((cancelSubscription) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/review`,
		jsonInit("POST", { decision, ...(cancelSubscription ? { cancelSubscription } : {}) })));
export const compVenue = (venueId: string, comped: boolean) => withBillingConfirmation((cancelSubscription) =>
	requestJson<{ venue: ManagedVenueDto }>(`/api/admin/venues/${venueId}/comp`,
		jsonInit("POST", { comped, ...(cancelSubscription ? { cancelSubscription } : {}) })));
export const fetchSiteAdmins = () => requestJson<{ admins: SiteAdmin[]; audit: RoleAuditEntry[] }>("/api/admin/site-admins", jsonInit("GET"));
export const grantSiteAdmin = (email: string) => requestJson("/api/admin/site-admins", jsonInit("POST", { email }));
export const revokeSiteAdmin = (userId: string) => requestJson(`/api/admin/site-admins/${userId}`, jsonInit("DELETE"));
