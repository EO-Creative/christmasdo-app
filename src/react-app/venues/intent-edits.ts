/** Pure edits of a search intent from the interpretation panel; every result is re-validated by finalizeIntent. */
import {
	directlyRequested, finalizeIntent, socialGameAlternatives, socialGamesRequested, withoutReferenceName,
	type IntentDraft, type SearchIntent,
} from "../../shared/search-intent.ts";
import { taxonomyCategory, vibeKeyword } from "../../shared/venue-taxonomy.ts";

function draftOf(intent: SearchIntent): IntentDraft {
	return {
		types: intent.types,
		activityCategories: intent.activityCategories,
		cuisineCategories: intent.cuisineCategories,
		drinkCategories: intent.drinkCategories ?? [],
		socialGames: intent.socialGames,
		keywords: intent.keywords ?? [],
		referenceVenues: intent.referenceVenues ?? [],
		limitations: intent.limitations,
		socialGameDetails: intent.details,
	};
}

const without = (values: Iterable<string> | undefined, removed: string[]) => [...(values ?? [])].filter((value) => !removed.includes(value));

export function removeCategory(intent: SearchIntent, id: string): SearchIntent {
	const draft = draftOf(intent);
	return finalizeIntent({
		...draft,
		activityCategories: without(draft.activityCategories, [id]),
		cuisineCategories: without(draft.cuisineCategories, [id]),
		drinkCategories: without(draft.drinkCategories, [id]),
	});
}

export function addCategory(intent: SearchIntent, id: string): SearchIntent {
	const category = taxonomyCategory(id);
	if (!category) return intent;
	const draft = draftOf(intent);
	return finalizeIntent({
		...draft,
		activityCategories: category.type === "activities" ? [...draft.activityCategories, id] : draft.activityCategories,
		cuisineCategories: category.type === "food" ? [...draft.cuisineCategories, id] : draft.cuisineCategories,
		drinkCategories: category.type === "drinks" ? [...(draft.drinkCategories ?? []), id] : draft.drinkCategories,
	});
}

export function removeKeyword(intent: SearchIntent, id: string): SearchIntent {
	const draft = draftOf(intent);
	return finalizeIntent({ ...draft, keywords: without(draft.keywords, [id]) });
}

export function addKeyword(intent: SearchIntent, id: string): SearchIntent {
	const draft = draftOf(intent);
	return finalizeIntent({ ...draft, keywords: [...(draft.keywords ?? []), id] });
}

/**
 * Turns social games off, with the fallback activities it added (bowling, mini-golf, arcades) unless the
 * description names them itself.
 */
export function removeSocialGames(intent: SearchIntent, prompt = ""): SearchIntent {
	const draft = draftOf(intent);
	const fallbacks = socialGameAlternatives.filter((id) => !directlyRequested(prompt, id));
	return finalizeIntent({ ...draft, socialGames: false, activityCategories: without(draft.activityCategories, fallbacks) });
}

/**
 * Removes an example venue and what only it contributed. Categories, keywords and social games that the
 * description asks for in its own words (not just by naming the venue) are kept.
 */
export function removeReference(intent: SearchIntent, name: string, prompt = ""): SearchIntent {
	const references = intent.referenceVenues ?? [];
	const removed = references.find((venue) => venue.name === name);
	if (!removed) return intent;
	const remaining = references.filter((venue) => venue !== removed);
	const text = withoutReferenceName(prompt, removed.name);
	const kept = new Set(remaining.flatMap((venue) => [...venue.categories, ...venue.keywords]));
	const exclusive = [...removed.categories, ...removed.keywords].filter((id) => !kept.has(id) && !directlyRequested(text, id));
	const draft = draftOf(intent);
	const keywords = without(draft.keywords, exclusive);
	const socialFromReference = removed.keywords.some((id) => vibeKeyword(id)?.socialGame);
	const socialGames = draft.socialGames && (!socialFromReference || socialGamesRequested(text) ||
		remaining.some((venue) => venue.keywords.some((id) => vibeKeyword(id)?.socialGame)));
	const fallbacks = draft.socialGames && !socialGames ? socialGameAlternatives.filter((id) => !directlyRequested(text, id)) : [];
	return finalizeIntent({
		...draft,
		socialGames,
		activityCategories: without(draft.activityCategories, [...exclusive, ...fallbacks]),
		cuisineCategories: without(draft.cuisineCategories, exclusive),
		drinkCategories: without(draft.drinkCategories, exclusive),
		keywords,
		referenceVenues: remaining,
	});
}
