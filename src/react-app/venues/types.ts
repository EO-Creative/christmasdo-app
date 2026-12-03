/** Client-side shapes of venue search results and shared searches (mirrors the Worker API). */
import type { SearchIntent, VenueType } from "../../shared/search-intent.ts";
import type { SearchAnchor } from "../../shared/venue-search.ts";

export interface Venue {
	id: string;
	/** Stable map identity (src/shared/venue-key.ts); missing on older cached or shared results. */
	sourceKey?: string;
	type: "node";
	lat?: number;
	lon?: number;
	center?: { lat: number; lon: number };
	distance?: number;
	category?: string;
	address?: string;
	tags: {
		name?: string;
		amenity?: string;
		leisure?: string;
		"addr:street"?: string;
		"addr:housenumber"?: string;
		"addr:city"?: string;
		"addr:postcode"?: string;
		website?: string;
		phone?: string;
		capacity?: string;
		price?: string;
	};
	/* Venue business profile, present only while the venue's listing is live (src/worker/lib/venues.ts). */
	venueId?: string;
	verified?: boolean;
	description?: string;
	capacitySeated?: number;
	capacityStanding?: number;
	pricePerHead?: { minPence: number | null; maxPence: number | null };
	privateHire?: boolean;
}

export interface SearchSnapshot {
	location: { label: string; lat: number; lon: number };
	groupSize: number;
	radiusKm: number;
	types: VenueType[];
	prompt?: string;
	intent?: SearchIntent;
	/** "Search near a venue": the search centre; `location` stays the town/city search. */
	anchor?: SearchAnchor;
	results: Record<VenueType, Venue[]>;
}

export interface VenueSearchResponse {
	results?: Partial<Record<VenueType, Venue[]>>;
}

export interface ShortlistItem {
	venueId: string;
	addedAt: number;
	votes: Record<VenueType, number>;
	votedByMe: VenueType[];
}

export interface SharedSearchResponse {
	id: string;
	createdAt: number;
	snapshot: SearchSnapshot;
	shortlist: ShortlistItem[];
}
