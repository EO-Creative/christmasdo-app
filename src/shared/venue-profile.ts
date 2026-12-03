/**
 * Venue business profiles: limits, categories and DTO shapes shared by the Worker
 * (src/worker/routes/business.ts, lib/venues.ts) and the client (src/react-app/business/).
 */
import type { VenueType } from "./search-intent.ts";

export const VENUE_DESCRIPTION_MAX = 600;
export const VENUE_NAME_MAX = 120;
export const VENUE_ADDRESS_MAX = 300;
export const VENUE_WEBSITE_MAX = 300;
export const VENUE_PHONE_MAX = 40;
export const VENUE_CAPACITY_MAX = 10000;
/** £1,000,000 per head: a sanity bound, not a business rule. */
export const VENUE_PRICE_MAX_PENCE = 100_000_000;
export const VENUE_CLAIM_NOTE_MAX = 500;
/** The price of a listing, shown on /business (billing decides what is actually charged). */
export const LISTING_PRICE_PENCE_PER_MONTH = 1000;

export type VenueStatus = "draft" | "pending_review" | "published" | "rejected";
export type ListingStatus = "inactive" | "active" | "comped";
export type VenueClaimStatus = "pending" | "approved" | "rejected";
export type VenueClaimMethod = "email_domain" | "manual";

/** Categories a business can choose, by venue type. Keys follow Geoapify's category names. */
export const venueCategoryOptions: Record<VenueType, ReadonlyArray<{ key: string; label: string }>> = {
	activities: [
		{ key: "entertainment.bowling_alley", label: "Bowling alley" },
		{ key: "entertainment.escape_game", label: "Escape room" },
		{ key: "entertainment.amusement_arcade", label: "Arcade" },
		{ key: "entertainment.miniature_golf", label: "Mini golf" },
		{ key: "entertainment.cinema", label: "Cinema" },
		{ key: "entertainment.culture.theatre", label: "Theatre" },
		{ key: "entertainment.activity_park", label: "Activity park" },
		{ key: "entertainment", label: "Other activity" },
	],
	food: [
		{ key: "catering.restaurant", label: "Restaurant" },
	],
	drinks: [
		{ key: "catering.pub", label: "Pub" },
		{ key: "catering.bar", label: "Bar" },
		{ key: "catering.biergarten", label: "Beer garden" },
		{ key: "adult.nightclub", label: "Nightclub" },
	],
};

export function isVenueCategory(type: VenueType, category: unknown): category is string {
	return typeof category === "string" && venueCategoryOptions[type].some((option) => option.key === category);
}

export function venueCategoryLabel(type: VenueType, category: string): string {
	return venueCategoryOptions[type].find((option) => option.key === category)?.label
		?? category.split(".").at(-1)?.replace(/_/g, " ") ?? "Venue";
}

/** The profile fields a business edits (PATCH /api/business/venues/:id). */
export interface VenueProfileFields {
	name: string;
	address: string | null;
	website: string | null;
	phone: string | null;
	venueType: VenueType;
	category: string;
	description: string | null;
	capacitySeated: number | null;
	capacityStanding: number | null;
	pricePerHeadMinPence: number | null;
	pricePerHeadMaxPence: number | null;
	privateHire: boolean;
}

/** A venue as its managers (and site admins) see it. */
export interface ManagedVenueDto extends VenueProfileFields {
	id: string;
	sourceKey: string | null;
	lat: number;
	lon: number;
	status: VenueStatus;
	listing: { status: ListingStatus; activeUntil: number | null; live: boolean };
	role: "owner" | "manager" | null;
	createdAt: number;
	updatedAt: number;
}

export interface VenueClaimDto {
	id: string;
	venueId: string;
	venueName: string;
	method: VenueClaimMethod;
	status: VenueClaimStatus;
	createdAt: number;
	decidedAt: number | null;
}

/** Extra fields added to a venue search result whose venue has a live profile (additive). */
export interface VenueProfileAugment {
	venueId: string;
	verified: true;
	description?: string;
	capacitySeated?: number;
	capacityStanding?: number;
	pricePerHead?: { minPence: number | null; maxPence: number | null };
	privateHire?: boolean;
}

/** The largest stated capacity, or undefined. */
export function profileCapacity(profile: { capacitySeated?: number | null; capacityStanding?: number | null }): number | undefined {
	const values = [profile.capacitySeated, profile.capacityStanding].filter((value): value is number => typeof value === "number");
	return values.length ? Math.max(...values) : undefined;
}

/** "£25", "£25.50". */
export function formatPounds(pence: number): string {
	const pounds = pence / 100;
	return `£${Number.isInteger(pounds) ? pounds.toLocaleString("en-GB") : pounds.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "£25–£40 per head", "From £25 per head", "Up to £40 per head", or "" when unknown. */
export function formatPricePerHead(price: { minPence: number | null; maxPence: number | null } | null | undefined): string {
	if (!price) return "";
	const { minPence, maxPence } = price;
	if (minPence !== null && maxPence !== null) {
		return minPence === maxPence ? `${formatPounds(minPence)} per head` : `${formatPounds(minPence)}–${formatPounds(maxPence)} per head`;
	}
	if (minPence !== null) return `From ${formatPounds(minPence)} per head`;
	if (maxPence !== null) return `Up to ${formatPounds(maxPence)} per head`;
	return "";
}
