import {
	activityTaxonomy, commonPlaceNames, cuisineTaxonomy, drinkTaxonomy, knownVenues, taxonomyCategory, vibeKeyword, vibeKeywords,
	type KnownVenue, type TaxonomyCategory, type VenueType,
} from "./venue-taxonomy.ts";

import { isVenueSourceKey } from "./venue-key.ts";

export type { VenueType } from "./venue-taxonomy.ts";

/** Where a reference venue's description came from. */
export type ReferenceSource = "nearby" | "knowledge" | "unknown";

/** A venue the user gave as an example ("somewhere like Flight Club"). */
export interface ReferenceVenue {
	/** As written by the user (or the canonical name of a well-known venue). */
	name: string;
	/** nearby: found near the search location; knowledge: what the venue is known to be; unknown: not identified. */
	source: ReferenceSource;
	types: VenueType[];
	/** Taxonomy categories that describe it. */
	categories: string[];
	/** Vibe keywords that describe it. */
	keywords: string[];
	/** Geoapify place id of the nearby match (excluded from results). */
	placeId?: string;
	/** Stable identity of the nearby match (src/shared/venue-key.ts), so a business-profile copy is excluded too. */
	sourceKey?: string;
	/** Address of the nearby match, for display. */
	address?: string;
}

export interface SearchIntentFilters {
	types: VenueType[];
	activityCategories: string[];
	cuisineCategories: string[];
	socialGames: boolean;
	/** Optional (added later): specific drinks categories; absent = all pubs, bars, beer gardens and clubs. */
	drinkCategories?: string[];
	/** Optional (added later): vibe keywords used to rank results. */
	keywords?: string[];
	/** Optional (added later): example venues; results are ranked by similarity and exclude them. */
	referenceVenues?: ReferenceVenue[];
}

export interface SearchIntent extends SearchIntentFilters {
	details: string[];
	limitations: string[];
}

export const MAX_CATEGORIES_PER_TYPE = 24;
export const MAX_DRINK_CATEGORIES = drinkTaxonomy.length;
export const MAX_KEYWORDS = 12;
export const MAX_REFERENCE_VENUES = 3;
export const MAX_REFERENCE_NAME_LENGTH = 80;

const venueTypes: VenueType[] = ["activities", "food", "drinks"];

/** Searched when social games are wanted (darts bars themselves come from the Drinks data). */
export const socialGameAlternatives: readonly string[] = Object.freeze(["entertainment.bowling_alley", "entertainment.miniature_golf", "entertainment.amusement_arcade"]);

/** Kept for saved snapshots: these exact detail strings were produced by earlier versions. */
const socialGameReferences: Array<{ terms: RegExp; detail: string }> = [
	{ terms: /\bflight\s*club\b/i, detail: "Flight Club-style social darts" },
	{ terms: /\bputt\s*shack\b/i, detail: "Puttshack-style social games" },
	{ terms: /\btop\s*golf\b/i, detail: "Topgolf-style social games" },
];

const directSocialGames = /\b(?:darts?|dartboards?|billiards?|snooker|pool\s+tables?|table\s+tennis|ping[ -]pong|shuffleboard)\b/i;
const clubbingTerms = /\b(?:clubbing|night\s*clubs?)\b/i;
const optionalPlanTerms = /\b(?:if\s+(?:they|we|you|anyone)\s+(?:want|would\s+like|choose|decide|like)|(?:can|will)\s+make\s+their\s+own\s+arrangements|optional(?:ly)?|if\s+(?:people|anyone)\s+(?:want|fancy|like)|after(?:wards)?\s+if)\b/i;
const negationTerms = /\b(?:no|not|nothing|without|avoid|avoiding|skip|exclude|excluding|don't want|do not want|never|hate|hates)\b/i;

export const allowedVenueTypes: readonly VenueType[] = Object.freeze([...venueTypes]);
export const allowedActivityCategories: readonly string[] = Object.freeze(activityTaxonomy.map(({ id }) => id));
export const allowedCuisineCategories: readonly string[] = Object.freeze(cuisineTaxonomy.map(({ id }) => id));
export const allowedDrinkCategories: readonly string[] = Object.freeze(drinkTaxonomy.map(({ id }) => id));
export const allowedKeywords: readonly string[] = Object.freeze(vibeKeywords.map(({ id }) => id));
const allCategories: readonly string[] = Object.freeze([...allowedActivityCategories, ...allowedCuisineCategories, ...allowedDrinkCategories]);

const socialGamesLimitation = "When Activities is selected, social-game alternatives and bars with explicit games data are included. Check the exact games and availability with venues.";
const optionalClubbingLimitation = "Clubbing was mentioned as an optional later plan, so Drinks was not suggested for it; select Drinks to include it.";
const indoorLimitation = "Indoor status is not consistently recorded, so an activity is not guaranteed to be indoors.";
const alcoholLimitation = "Beer and wine menus are not verified; Drinks results are pubs and bars, not confirmed drink options.";
const budgetLimitation = "Venue prices and budget fit are not available in the place data.";
const optionalDrinksLimitation = "Drinks were mentioned as an optional later plan, so Drinks was not suggested; select Drinks to include them.";
export const referenceLimitation = "Similar venues are matched on OpenStreetMap categories and tags, which can be incomplete; check each venue.";
export const unknownReferenceLimitation = "An example venue could not be identified; add categories to search for something similar.";
const allowedLimitations = [
	socialGamesLimitation, optionalClubbingLimitation, indoorLimitation, alcoholLimitation, budgetLimitation,
	optionalDrinksLimitation, referenceLimitation, unknownReferenceLimitation,
];
export const limitationTexts = Object.freeze({ optionalDrinks: optionalDrinksLimitation, optionalClubbing: optionalClubbingLimitation });

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function allowedArray(value: unknown, allowed: readonly string[], max = allowed.length): value is string[] {
	return Array.isArray(value) && value.length <= Math.min(max, allowed.length) &&
		Array.from(value).every((item) => typeof item === "string" && allowed.includes(item)) && new Set(value).size === value.length;
}

function hasOnlyKeys(value: Record<string, unknown>, required: string[], optional: string[] = []): boolean {
	const keys = Object.keys(value);
	return required.every((key) => Object.prototype.hasOwnProperty.call(value, key)) &&
		keys.every((key) => required.includes(key) || optional.includes(key));
}

const referenceNamePattern = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} &'’!.,+:@#-]*$/u;

/** A trimmed, printable venue name of 1–80 characters (it is displayed and searched for). */
export function isValidReferenceName(value: unknown): value is string {
	return typeof value === "string" && value === value.trim() && value.length >= 1 &&
		value.length <= MAX_REFERENCE_NAME_LENGTH && referenceNamePattern.test(value);
}

export function isReferenceVenue(value: unknown): value is ReferenceVenue {
	if (!isRecord(value) || !hasOnlyKeys(value, ["name", "source", "types", "categories", "keywords"], ["placeId", "sourceKey", "address"])) return false;
	if (!isValidReferenceName(value.name) || !["nearby", "knowledge", "unknown"].includes(value.source as string)) return false;
	if (!allowedArray(value.types, allowedVenueTypes) || !allowedArray(value.categories, allCategories, 8) ||
		!allowedArray(value.keywords, allowedKeywords, 8)) return false;
	if (value.placeId !== undefined && (typeof value.placeId !== "string" || !/^[A-Za-z0-9_-]{1,200}$/.test(value.placeId))) return false;
	if (value.sourceKey !== undefined && !isVenueSourceKey(value.sourceKey)) return false;
	if (value.address !== undefined && (typeof value.address !== "string" || value.address.length < 1 || value.address.length > 200 ||
		/[\p{Cc}<>]/u.test(value.address))) return false;
	return value.source === "nearby" || (value.placeId === undefined && value.sourceKey === undefined && value.address === undefined);
}

const filterKeys = ["types", "activityCategories", "cuisineCategories", "socialGames"];
const optionalFilterKeys = ["drinkCategories", "keywords", "referenceVenues"];

function validFilters(value: Record<string, unknown>): boolean {
	if (!allowedArray(value.types, allowedVenueTypes) ||
		!allowedArray(value.activityCategories, allowedActivityCategories, MAX_CATEGORIES_PER_TYPE) ||
		!allowedArray(value.cuisineCategories, allowedCuisineCategories, MAX_CATEGORIES_PER_TYPE) || typeof value.socialGames !== "boolean") return false;
	if (value.drinkCategories !== undefined && !allowedArray(value.drinkCategories, allowedDrinkCategories, MAX_DRINK_CATEGORIES)) return false;
	if (value.keywords !== undefined && !allowedArray(value.keywords, allowedKeywords, MAX_KEYWORDS)) return false;
	if (value.referenceVenues !== undefined) {
		if (!Array.isArray(value.referenceVenues) || value.referenceVenues.length > MAX_REFERENCE_VENUES ||
			!value.referenceVenues.every(isReferenceVenue)) return false;
		const names = value.referenceVenues.map((venue) => venue.name.toLocaleLowerCase());
		if (new Set(names).size !== names.length) return false;
	}
	const types = value.types as VenueType[];
	return (!(value.activityCategories.length || value.socialGames) || types.includes("activities")) &&
		(!value.cuisineCategories.length || types.includes("food")) &&
		(!(value.drinkCategories as string[] | undefined)?.length || types.includes("drinks"));
}

export function isSearchIntentFilters(value: unknown): value is SearchIntentFilters {
	return isRecord(value) && hasOnlyKeys(value, filterKeys, optionalFilterKeys) && validFilters(value);
}

function detailsFor(filters: SearchIntentFilters): string[] {
	return [
		...(filters.socialGames ? ["social games", ...socialGameReferences.map(({ detail }) => detail)] : []),
		...[...filters.activityCategories, ...filters.cuisineCategories, ...(filters.drinkCategories ?? [])]
			.map((id) => taxonomyCategory(id)?.label ?? ""),
	];
}

/**
 * Validates an intent from a client or a saved snapshot. Intents saved before drinkCategories, keywords and
 * referenceVenues existed have none of those keys and remain valid.
 */
export function isSearchIntent(value: unknown): value is SearchIntent {
	if (!isRecord(value) || !hasOnlyKeys(value, [...filterKeys, "details", "limitations"], optionalFilterKeys) || !validFilters(value)) return false;
	const allowedDetails = detailsFor(value as unknown as SearchIntentFilters);
	return allowedArray(value.details, allowedDetails) && allowedArray(value.limitations, allowedLimitations);
}

export interface IntentDraft {
	types: Iterable<VenueType>;
	activityCategories: Iterable<string>;
	cuisineCategories: Iterable<string>;
	drinkCategories?: Iterable<string>;
	socialGames: boolean;
	keywords?: Iterable<string>;
	referenceVenues?: ReferenceVenue[];
	limitations?: Iterable<string>;
	/** "Flight Club-style social darts" style details, shown when socialGames is set. */
	socialGameDetails?: Iterable<string>;
}

function uniqueAllowed(values: Iterable<string> | undefined, allowed: readonly string[], max: number): string[] {
	return [...new Set([...(values ?? [])].filter((value) => allowed.includes(value)))].slice(0, max);
}

/**
 * Builds a consistent, valid intent: drops unknown values, de-duplicates (keeping order), adds the types its
 * categories need, recomputes details, and omits empty optional fields (so old-shaped intents stay identical).
 */
export function finalizeIntent(draft: IntentDraft): SearchIntent {
	const activityCategories = uniqueAllowed(draft.activityCategories, allowedActivityCategories, MAX_CATEGORIES_PER_TYPE);
	const cuisineCategories = uniqueAllowed(draft.cuisineCategories, allowedCuisineCategories, MAX_CATEGORIES_PER_TYPE);
	const drinkCategories = uniqueAllowed(draft.drinkCategories, allowedDrinkCategories, MAX_DRINK_CATEGORIES);
	const keywords = uniqueAllowed(draft.keywords, allowedKeywords, MAX_KEYWORDS);
	const seen = new Set<string>();
	const referenceVenues = (draft.referenceVenues ?? []).filter((venue) => {
		const key = venue.name.toLocaleLowerCase();
		if (seen.has(key) || !isReferenceVenue(venue)) return false;
		seen.add(key);
		return true;
	}).slice(0, MAX_REFERENCE_VENUES);
	const socialGames = draft.socialGames;
	const types = new Set(draft.types);
	if (activityCategories.length || socialGames) types.add("activities");
	if (cuisineCategories.length) types.add("food");
	if (drinkCategories.length) types.add("drinks");
	const references = [...(draft.socialGameDetails ?? [])].filter((detail) => socialGameReferences.some((reference) => reference.detail === detail));
	const details = [
		...(socialGames ? (references.length ? references : ["social games"]) : []),
		...[...activityCategories, ...cuisineCategories, ...drinkCategories].map((id) => taxonomyCategory(id)!.label),
	].filter((label, index, values) => values.indexOf(label) === index);
	const limitations = uniqueAllowed(draft.limitations, allowedLimitations, allowedLimitations.length);
	if (socialGames && !limitations.includes(socialGamesLimitation)) limitations.unshift(socialGamesLimitation);
	if (!socialGames && limitations.includes(socialGamesLimitation)) limitations.splice(limitations.indexOf(socialGamesLimitation), 1);
	if (referenceVenues.length && !limitations.includes(referenceLimitation)) limitations.push(referenceLimitation);
	const unknownReference = referenceVenues.some((venue) => venue.source === "unknown" && !venue.categories.length && !venue.keywords.length);
	if (unknownReference && !limitations.includes(unknownReferenceLimitation)) limitations.push(unknownReferenceLimitation);
	if (!unknownReference && limitations.includes(unknownReferenceLimitation)) limitations.splice(limitations.indexOf(unknownReferenceLimitation), 1);
	if (!referenceVenues.length && limitations.includes(referenceLimitation)) limitations.splice(limitations.indexOf(referenceLimitation), 1);
	return {
		types: venueTypes.filter((type) => types.has(type)),
		activityCategories,
		cuisineCategories,
		socialGames,
		...(drinkCategories.length ? { drinkCategories } : {}),
		...(keywords.length ? { keywords } : {}),
		...(referenceVenues.length ? { referenceVenues } : {}),
		details,
		limitations,
	};
}

/** Adds what a reference venue is (its categories and keywords) to an intent draft. */
export function applyReferenceVenues(draft: IntentDraft, referenceVenues: ReferenceVenue[], excluded: readonly string[] = []): IntentDraft {
	const types = new Set(draft.types);
	const activity = [...draft.activityCategories];
	const cuisine = [...draft.cuisineCategories];
	const drinks = [...(draft.drinkCategories ?? [])];
	const keywords = [...(draft.keywords ?? [])];
	let socialGames = draft.socialGames;
	for (const venue of referenceVenues) {
		for (const type of venue.types) types.add(type);
		for (const id of venue.categories) {
			if (excluded.includes(id)) continue;
			const category = taxonomyCategory(id);
			if (category?.type === "activities") activity.push(id);
			else if (category?.type === "food") cuisine.push(id);
			else if (category?.type === "drinks") drinks.push(id);
		}
		for (const id of venue.keywords) {
			if (excluded.includes(id)) continue;
			keywords.push(id);
			if (vibeKeyword(id)?.socialGame) socialGames = true;
		}
	}
	if (socialGames && !draft.socialGames) {
		for (const id of socialGameAlternatives) if (!excluded.includes(id)) activity.push(id);
	}
	return { ...draft, types, activityCategories: activity, cuisineCategories: cuisine, drinkCategories: drinks, keywords, socialGames, referenceVenues: [...(draft.referenceVenues ?? []), ...referenceVenues] };
}

function clauseStartBefore(text: string, index: number): number {
	return Math.max(
		text.lastIndexOf(",", index),
		text.lastIndexOf(";", index),
		text.lastIndexOf(".", index),
		text.lastIndexOf("!", index),
		text.lastIndexOf("?", index),
		text.lastIndexOf(" but ", index),
	) + 1;
}

/** "clubbing if they want", "drinks after for anyone who fancies it": an optional plan stated after the term. */
const optionalSuffixTerms = /^[^,.;!?]{0,25}?\b(?:if\s+(?:they|we|you|anyone|people|everyone)\s+(?:want|wants|would\s+like|like|fancy|fancies)|for\s+(?:anyone|those)\s+who\s+(?:wants?|fancies|fancy|likes?))\b/i;

function isOptionalAt(text: string, match: RegExpExecArray | RegExpMatchArray): boolean {
	const index = match.index ?? 0;
	return optionalPlanTerms.test(text.slice(clauseStartBefore(text, index), index)) ||
		optionalSuffixTerms.test(text.slice(index + match[0].length));
}

function requestedMatch(text: string, terms: RegExp, ignoreOptionalPlans = false): boolean {
	for (const match of text.matchAll(new RegExp(terms.source, "gi"))) {
		const prefix = text.slice(clauseStartBefore(text, match.index), match.index);
		if (!negationTerms.test(prefix) && !(ignoreOptionalPlans && isOptionalAt(text, match))) return true;
	}
	return false;
}

function excludedMatch(text: string, terms: RegExp): boolean {
	for (const match of text.matchAll(new RegExp(terms.source, "gi"))) {
		if (negationTerms.test(text.slice(clauseStartBefore(text, match.index), match.index))) return true;
	}
	return false;
}

function hasOptionalMention(text: string, terms: RegExp): boolean {
	for (const match of text.matchAll(new RegExp(terms.source, "gi"))) {
		if (isOptionalAt(text, match)) return true;
	}
	return false;
}

function withoutMiniGolf(text: string): string {
	return text.replace(/\b(?:mini(?:ature)?|crazy|putt(?:ing)?)[\s-]?golf\b/gi, " minigolf ").replace(/\btop\s*golf\b/gi, " topgolf ");
}

function termsMatch(entry: TaxonomyCategory, text: string, test: (text: string, terms: RegExp) => boolean): boolean {
	if (!entry.terms) return false;
	return test(entry.id === "sport.golf_course" ? withoutMiniGolf(text) : text, entry.terms);
}

export function excludedActivityCategories(prompt: string): string[] {
	const text = prompt.trim();
	return activityTaxonomy
		.filter((entry) => termsMatch(entry, text, excludedMatch) && !termsMatch(entry, text, requestedMatch))
		.map(({ id }) => id);
}

/** Every category and keyword the description explicitly rules out ("no karaoke", "not Italian"). */
/** Whether the description itself asks for a category or keyword (used to keep it when an example venue is removed). */
export function directlyRequested(prompt: string, id: string): boolean {
	const text = prompt.trim();
	const entry = [...activityTaxonomy, ...cuisineTaxonomy, ...drinkTaxonomy].find((item) => item.id === id);
	if (entry) return termsMatch(entry, text, requestedMatch);
	const keyword = vibeKeyword(id);
	return Boolean(keyword && requestedMatch(text, keyword.terms));
}

const evidenceStopWords = new Set(["restaurants", "restaurant", "centres", "centre", "and", "the", "parks", "options", "tracks", "houses"]);

/**
 * Whether the description gives evidence for a model-suggested category or keyword: its phrase rule matches,
 * or (categories only) a distinctive word of its label or id appears ("zoo" for zoos, "tapas" for tapas).
 */
export function mentionedInDescription(prompt: string, id: string): boolean {
	if (directlyRequested(prompt, id)) return true;
	const entry = [...activityTaxonomy, ...cuisineTaxonomy, ...drinkTaxonomy].find((item) => item.id === id);
	if (!entry) return false;
	const words = `${entry.label} ${id.slice(id.lastIndexOf(".") + 1)}`.toLocaleLowerCase().split(/[\s_-]+/)
		.filter((word) => word.length >= 4 && !evidenceStopWords.has(word))
		.map((word) => word.replace(/(?:ies|es|s)$/, ""));
	const text = prompt.toLocaleLowerCase();
	return words.some((word) => word.length >= 3 && new RegExp(`\\b${word.replace(/[^\p{L}\p{N}]/gu, "")}`, "u").test(text));
}

/** Broad wording for each venue type ("a few pints", "a knees-up", "a bite to eat"). */
const foodCue = /\b(?:food|dinner|lunch|meal|restaurants?|cuisine|eat|eating|dine|dining|feast|supper|brunch|grub|bite\s+to\s+eat)\b/i;
const drinksCue = /\b(?:drinks?|drinking|bars?|pubs?|beers?|wine|alcohol|cocktails?|pints?|boozy|booze|boozer|knees[\s-]?up|piss[\s-]?up|tipples?)\b/i;
const activitiesCue = /\b(?:activities|activity|things?\s+to\s+do|entertainment|games?|competitive|experience)\b/i;
const typeCues: Record<VenueType, RegExp> = { activities: activitiesCue, food: foodCue, drinks: drinksCue };

/** Whether the description has broad wording for a venue type (negated or optional mentions do not count). */
export function typeCued(prompt: string, type: VenueType): boolean {
	return requestedMatch(prompt.trim(), typeCues[type], true);
}

/** Whether the description itself asks for social games (darts, ping pong, "social games"…). */
export function socialGamesRequested(prompt: string): boolean {
	return requestedMatch(prompt.trim(), directSocialGames) || vibeKeywords.some((keyword) => keyword.socialGame && requestedMatch(prompt.trim(), keyword.terms));
}

/** The description with an example venue's name blanked out, so its own words do not count as requests. */
export function withoutReferenceName(prompt: string, name: string): string {
	const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	let text = prompt.replace(new RegExp(escaped, "gi"), " ");
	const known = knownVenueFor(name);
	if (known) text = text.replace(new RegExp(known.match.source, "gi"), " ");
	return text;
}

export function excludedTerms(prompt: string): string[] {
	const text = prompt.trim();
	return [
		...[...activityTaxonomy, ...cuisineTaxonomy, ...drinkTaxonomy]
			.filter((entry) => termsMatch(entry, text, excludedMatch) && !termsMatch(entry, text, requestedMatch)).map(({ id }) => id),
		...vibeKeywords.filter(({ terms }) => excludedMatch(text, terms) && !requestedMatch(text, terms)).map(({ id }) => id),
	];
}

// --- Reference venues ("somewhere like X") -------------------------------------------------------------

const referenceTrigger = /\b((?:somewhere|something|someplace|place|places|venue|venues|spot|anywhere|bar|restaurant|pub)\s+)?((?:a\s+(?:bit|little)|kind\s+of|sort\s+of|just|more|really)\s+)?(like|similar\s+to|such\s+as|akin\s+to|in\s+the\s+style\s+of|along\s+the\s+lines\s+of|the\s+same\s+as|same\s+vibe\s+as|the\s+vibe\s+of|reminds?\s+(?:me|us)\s+of|(?:loved|enjoyed|liked)|(?:went|been)\s+to|(?:night|evening|party|do|time|meal|christmas\s+do)\s+at|at)\s+/gi;
const referenceStop = /[,.;!?()\n]|\s(?:and|or|but|with|for|near|in|on|at|then|so|because|which|that|where|who|last|this|next|again|though|please|plus|maybe|instead|before|after|was|were|is|are|as|if|from|to|we|they|it)\b/i;
/** "The Crown and Anchor": a capitalised name continues over "and"/"&" when capitalised words follow. */
const nameContinuation = /^\s(?:and|&)\s+(\p{Lu}[\p{L}\p{N}'’]*(?:\s+\p{Lu}[\p{L}\p{N}'’]*){0,2})(?=$|[\s,.;!?)])/u;
const verbBeforeLike = /(?:\b(?:would|we|i|they|you|people|everyone|folks|team|guys|also|really|might|may|do|don't|doesn't|did|didn't|feel|feels|look|looks|seem|seems|sound|sounds|still|all|who)|'d)\s*$/i;
const genericReferenceWords = /\b(?:food|foods|restaurants?|places?|bars?|pubs?|clubs?|venues?|spots?|hotels?|night|nights|out|vibes?|style|ones?|cuisine|kind|sort|thing|things|stuff|experience|atmosphere|setting|evening|party|do)\b/gi;
const nonVenueWords = /^(?:that|this|it|them|those|these|before|usual|ours?|theirs?|what|anything|something|somewhere|everything|everyone|one|the\s+\w+\s+(?:before|last\s+\w+)|last\s+(?:time|year|christmas|week|month)|a|an|some|the|to|me|us|you|him|her|we|i)$/i;
/** Plans and occasions, not venues ("something like Christmas dinner", "like Secret Santa"). */
const nonVenuePhrases = /^(?:the\s+)?(?:(?:a\s+)?(?:christmas|xmas|festive|office|work|team|staff|company|leaving|summer|winter|(?:mon|tues|wednes|thurs|fri|satur|sun)day|weekend|birthday)\s+(?:dinner|lunch|meal|party|parties|do|drinks|night|outing|social|celebration|market|jumper|break)s?|secret\s+santa|team[\s-]?building|a\s+(?:meal|night\s+out|knees[\s-]up)|christmas|xmas|christmas\s+eve|boxing\s+day|easter|new\s+year(?:['’]s)?(?:\s+eve)?|last\s+year(?:['’]s)?(?:\s+\w+)?|before|(?:mon|tues|wednes|thurs|fri|satur|sun)day|january|february|march|april|may|june|july|august|september|october|november|december|work|home|the\s+office|lunchtime|midnight|noon)$/i;

function knownVenueFor(name: string): KnownVenue | undefined {
	const lower = name.toLocaleLowerCase();
	return knownVenues.find((venue) => venue.name.toLocaleLowerCase() === lower) ?? knownVenues.find((venue) => venue.match.test(name));
}

/** Comparison key for example-venue names: case, accents, punctuation, "The" and possessives ignored. */
export function referenceKey(name: string): string {
	return name.toLocaleLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/['’]s\b/g, "").replace(/&/g, " and ")
		.replace(/[^\p{L}\p{N}]+/gu, " ").replace(/^the\s+/, "").trim();
}

/**
 * Towns, cities and well-known areas, or a part of the search location's own label ("Leeds, West Yorkshire"):
 * "somewhere like Shoreditch" names an area, not a venue to look up.
 */
export function isLikelyPlaceName(name: string, locationLabel?: string): boolean {
	const key = referenceKey(name);
	if (!key) return true;
	if (commonPlaceNames.test(key)) return true;
	if (!locationLabel) return false;
	const parts = locationLabel.split(/[,/]/).map(referenceKey).filter(Boolean);
	return parts.some((part) => part === key || part.split(" ").includes(key) && key.length >= 4);
}

function isGenericPhrase(phrase: string): boolean {
	if (nonVenuePhrases.test(phrase.trim())) return true;
	const remaining = phrase.replace(genericReferenceWords, " ").replace(/\s+/g, " ").trim();
	if (!remaining || nonVenueWords.test(remaining) || /^(?:a|an|some|any|my|our|their|your)\b/i.test(phrase)) return true;
	const covers = (terms: RegExp | undefined) => {
		if (!terms) return false;
		const match = remaining.match(new RegExp(terms.source, "i"));
		return Boolean(match && match[0].length >= remaining.replace(/^(?:the|a|an)\s+/i, "").length);
	};
	return [...activityTaxonomy, ...cuisineTaxonomy, ...drinkTaxonomy].some(({ terms }) => covers(terms)) ||
		vibeKeywords.some(({ terms }) => covers(terms));
}

/** "… at X", "… to X", "… in X" (but not "our night at X" or "we went to X"): the venue is where they plan to go. */
function isPlanMention(before: string): boolean {
	if (/\b(?:night|evening|party|do|time|meal)\s+at\s+(?:the\s+)?$/i.test(before) || /\b(?:went|been)\s+to\s+(?:the\s+)?$/i.test(before)) return false;
	return /\b(?:at|to|in)\s+(?:the\s+)?$/i.test(before);
}

/** "Italian", "Bowling": a cuisine or activity word ends a name ("like Dishoom and Italian food"); "Pints" does not. */
function isFoodOrActivityWord(word: string): boolean {
	if (nonVenuePhrases.test(word.trim())) return true;
	return [...activityTaxonomy, ...cuisineTaxonomy].some(({ terms }) => {
		const match = terms ? word.match(new RegExp(terms.source, "i")) : null;
		return Boolean(match && match[0].length >= word.trim().length);
	});
}

/**
 * Example venue names in a description: well-known venues anywhere ("we liked flight club"), and names after
 * "like", "similar to", "such as" … ("somewhere like The Alchemist"). Generic phrases ("like Italian food",
 * "I'd like to", "like Christmas dinner") and places ("like Leeds", or parts of `locationLabel`) are
 * ignored. At most three, in order of appearance.
 */
export function extractReferenceNames(prompt: string, locationLabel?: string): string[] {
	const text = prompt.trim();
	const found: Array<{ name: string; index: number }> = [];
	const add = (name: string, index: number) => {
		if (!found.some((item) => referenceKey(item.name) === referenceKey(name))) found.push({ name, index });
	};
	const anchoredSimilarity = /\b(?:similar|same|like\s+(?:that|it|this|them)|that\s+kind|that\s+sort)\b/i.test(text);
	for (const venue of knownVenues) {
		const match = new RegExp(venue.match.source, "i").exec(text);
		// "Dinner at Dishoom" is the plan itself, not an example to find alternatives to.
		if (match && requestedMatch(text, venue.match) && (anchoredSimilarity || !isPlanMention(text.slice(0, match.index)))) add(venue.name, match.index);
	}
	for (const match of text.matchAll(referenceTrigger)) {
		const [, placeWord, , trigger] = match;
		// Past visits ("we loved X", "our night at X", "we went to X") name a favourite; a bare "at X" may be
		// the plan itself ("dinner at X"), so it only counts when the description asks for something similar.
		const bareAt = /^at$/i.test(trigger);
		const verb = /^(?:loved|enjoyed|liked|went|been)/i.test(trigger) || /\sat$/i.test(trigger) || bareAt;
		const bare = !placeWord && /^like$/i.test(trigger);
		if (bare && verbBeforeLike.test(text.slice(0, match.index))) continue;
		if (bareAt && !anchoredSimilarity) continue;
		const start = match.index + match[0].length;
		const rest = text.slice(start, start + 120);
		const stop = rest.search(referenceStop);
		let candidate = (stop >= 0 ? rest.slice(0, stop) : rest).trim().replace(/^the\s+(?=[a-z])/, "");
		const capitalised = /^(?:The\s+)?\p{Lu}|^\p{N}/u.test(candidate);
		if (stop >= 0 && capitalised && !knownVenueFor(candidate)) {
			const continuation = nameContinuation.exec(rest.slice(stop));
			if (continuation && !knownVenueFor(continuation[1]) && !isFoodOrActivityWord(continuation[1]) && !isLikelyPlaceName(continuation[1], locationLabel)) {
				candidate = `${candidate} and ${continuation[1]}`;
			}
		}
		candidate = candidate.trim();
		const words = candidate.split(/\s+/).filter(Boolean);
		if (!words.length || words.length > 6) continue;
		// Check the curated list before stripping a possessive ("Nando's" is a known venue, "Nando" is not).
		const known = knownVenueFor(candidate) ?? knownVenueFor(candidate.replace(/['’]s$/, ""));
		if (known) {
			add(known.name, start);
			continue;
		}
		// Without a "somewhere/place" cue, a proper name is required ("like Dishoom", not "like going out").
		if ((bare || verb) && !capitalised) continue;
		if (isGenericPhrase(candidate) || isLikelyPlaceName(candidate, locationLabel)) continue;
		const prefix = text.slice(clauseStartBefore(text, match.index), match.index);
		if (negationTerms.test(prefix)) continue;
		const name = candidate.slice(0, MAX_REFERENCE_NAME_LENGTH).trim();
		if (name.length < 2 || !isValidReferenceName(name)) continue;
		add(name, start);
	}
	return found.sort((first, second) => first.index - second.index).slice(0, MAX_REFERENCE_VENUES).map(({ name }) => name);
}

/** What a well-known venue is, as a reference venue (no network). */
export function knownReferenceVenue(name: string): ReferenceVenue | undefined {
	const known = knownVenueFor(name);
	if (!known) return undefined;
	const types = new Set<VenueType>(known.types ?? []);
	for (const id of known.categories) {
		const category = taxonomyCategory(id);
		if (category) types.add(category.type);
	}
	if (!types.size && known.keywords.some((id) => vibeKeyword(id)?.socialGame)) types.add("activities");
	return {
		name: known.name, source: "knowledge", types: venueTypes.filter((type) => types.has(type)),
		categories: known.categories.slice(0, 8), keywords: known.keywords.slice(0, 8),
	};
}

export function knownVenueDescription(name: string): string | undefined {
	return knownVenueFor(name)?.description;
}

export function unknownReferenceVenue(name: string): ReferenceVenue {
	return { name, source: "unknown", types: [], categories: [], keywords: [] };
}

// --- Phrase-rule parser (no AI) ------------------------------------------------------------------------

export interface ParsedDescription {
	draft: IntentDraft;
	optionalDrinks: boolean;
	excluded: string[];
	referenceNames: string[];
}

/** The phrase-rule reading of a description, before reference venues are applied. */
export function parseDescription(prompt: string, locationLabel?: string): ParsedDescription {
	const text = prompt.trim();
	const cuisineMatches = cuisineTaxonomy.filter((entry) => termsMatch(entry, text, requestedMatch)).map(({ id }) => id);
	const activityMatches = activityTaxonomy.filter((entry) => termsMatch(entry, text, requestedMatch)).map(({ id }) => id);
	const drinkMatches = drinkTaxonomy.filter((entry) => entry.terms && requestedMatch(text, entry.terms, true)).map(({ id }) => id);
	const keywordMatches = vibeKeywords.filter(({ terms }) => requestedMatch(text, terms)).map(({ id }) => id);
	const socialGameReferenceMatches = socialGameReferences.filter(({ terms }) => requestedMatch(text, terms));
	const socialGames = socialGameReferenceMatches.length > 0 || requestedMatch(text, directSocialGames) ||
		keywordMatches.some((id) => vibeKeyword(id)?.socialGame);
	if (socialGames) {
		for (const id of socialGameAlternatives) {
			const entry = activityTaxonomy.find((item) => item.id === id)!;
			if (!termsMatch(entry, text, excludedMatch) && !activityMatches.includes(id)) activityMatches.push(id);
		}
	}
	const requestsSports = requestedMatch(text, /\bsports?\b(?!\s+(?:bars?|screens?|tvs?|on\s+tv))/i);
	const requestsActivities = requestedMatch(text, activitiesCue);
	const requestsFood = requestedMatch(text, foodCue) || cuisineMatches.length > 0;
	const requestsClubbing = requestedMatch(text, clubbingTerms, true);
	const optionalClubbing = hasOptionalMention(text, clubbingTerms);
	const optionalDrinks = hasOptionalMention(text, /\b(?:drinks?|bars?|pubs?)\b/i) && !requestedMatch(text, /\b(?:drinks?|bars?|pubs?)\b/i, true);
	const requestsDrinks = requestedMatch(text, drinksCue) || requestsClubbing || drinkMatches.length > 0;
	const types = new Set<VenueType>();
	if (requestsSports || requestsActivities || activityMatches.length > 0 || socialGames) types.add("activities");
	if (requestsFood) types.add("food");
	if (requestsDrinks && !(optionalDrinks && !requestsClubbing)) types.add("drinks");
	if (requestsSports && !activityMatches.some((id) => ["sport.sports_centre", "sport.sports_hall", "sport.ice_rink", "entertainment.bowling_alley"].includes(id))) {
		activityMatches.push("sport.sports_centre", "sport.sports_hall", "sport.ice_rink", "entertainment.bowling_alley");
	}
	if (!types.size) {
		for (const id of keywordMatches) for (const type of vibeKeyword(id)?.implies ?? []) types.add(type);
	}

	const limitations: string[] = [];
	if (optionalClubbing && !requestsClubbing) limitations.push(optionalClubbingLimitation);
	else if (optionalDrinks && requestsDrinks && !types.has("drinks")) limitations.push(optionalDrinksLimitation);
	if (requestedMatch(text, /\bindoors?\b/i)) limitations.push(indoorLimitation);
	if (requestedMatch(text, /\b(?:beer|wine|alcohol|cocktails?)\b/i)) limitations.push(alcoholLimitation);
	if (requestedMatch(text, /\b(?:budget|mid[ -]?range|moderate|cheap|affordable|expensive|price[ -]?range)\b/i)) limitations.push(budgetLimitation);

	return {
		draft: {
			types,
			activityCategories: activityMatches,
			cuisineCategories: cuisineMatches,
			drinkCategories: requestsClubbing || !drinkMatches.includes("adult.nightclub") ? drinkMatches : drinkMatches.filter((id) => id !== "adult.nightclub"),
			socialGames,
			keywords: keywordMatches,
			limitations,
			socialGameDetails: socialGameReferenceMatches.map(({ detail }) => detail),
		},
		optionalDrinks: optionalDrinks || (optionalClubbing && !requestsClubbing),
		excluded: excludedTerms(text),
		referenceNames: extractReferenceNames(text, locationLabel),
	};
}

/** Phrase-rule interpretation with built-in knowledge of well-known venues (no network, no AI). */
export function parseSearchIntent(prompt: string): SearchIntent {
	const parsed = parseDescription(prompt);
	const references = parsed.referenceNames.map((name) => knownReferenceVenue(name) ?? unknownReferenceVenue(name));
	return finalizeIntent(applyReferenceVenues(parsed.draft, references, parsed.excluded));
}

/** Short human description of what a reference venue was understood to be. */
export function describeReferenceVenue(venue: ReferenceVenue): string {
	const parts = [
		...venue.categories.map((id) => taxonomyCategory(id)?.label ?? ""),
		...venue.keywords.filter((id) => id !== "social_games" || !venue.keywords.some((other) => other !== id && vibeKeyword(other)?.socialGame))
			.map((id) => vibeKeyword(id)?.label ?? ""),
	].filter(Boolean);
	return [...new Set(parts)].join(", ");
}
