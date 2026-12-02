/**
 * Office awards: shared constants, the starter pack and pure tally logic. Used by the Worker
 * (routes/awards.ts) and the client (react-app/fun). No I/O here; unit-tested in awards.test.mjs.
 */

export const AWARDS_PHASES = ["setup", "voting", "revealed"] as const;
export type AwardsPhase = (typeof AWARDS_PHASES)[number];

export const MAX_AWARD_CATEGORIES = 15;
export const AWARD_TITLE_MAX = 60;
export const AWARD_DESCRIPTION_MAX = 140;
export const AWARD_EMOJI_MAX = 16;
export const DEFAULT_AWARD_EMOJI = "🏆";

export function isAwardsPhase(value: unknown): value is AwardsPhase {
	return typeof value === "string" && (AWARDS_PHASES as readonly string[]).includes(value);
}

/**
 * A short emoji such as "🎄" or "👩‍💻": at most {@link AWARD_EMOJI_MAX} UTF-16 units, at least one
 * pictographic character, and no letters, digits, whitespace or control characters.
 */
export function isValidAwardEmoji(value: unknown): value is string {
	if (typeof value !== "string" || value.length === 0 || value.length > AWARD_EMOJI_MAX) return false;
	if (!/[\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(value)) return false;
	return !/[\p{L}\p{N}\s\p{Cc}]/u.test(value);
}

export interface StarterAward {
	title: string;
	description: string;
	emoji: string;
}

/** Kind, office-safe categories the organiser can add in one click. */
export const STARTER_AWARDS: readonly StarterAward[] = [
	{ emoji: "🧶", title: "Best Christmas jumper", description: "Knitwear so festive it could guide Santa’s sleigh." },
	{ emoji: "📬", title: "Inbox hero", description: "Always replies, always helpful, somehow never buried in email." },
	{ emoji: "🫖", title: "Tea-round hero", description: "Always first to the kettle, never forgets who takes sugar." },
	{ emoji: "📅", title: "Best meeting host", description: "Keeps it short, kind and on time, with an agenda and everything." },
	{ emoji: "🧘", title: "Calmest under deadline", description: "Unflappable when the deadline moved to yesterday." },
	{ emoji: "🪴", title: "Best desk plant parent", description: "Their plants are thriving. Ours are… resting." },
	{ emoji: "😂", title: "Office comedian", description: "Reliably makes Monday mornings better." },
	{ emoji: "🙋", title: "Always happy to help", description: "The person we all go to first (sorry!)." },
	{ emoji: "🎧", title: "Best work playlist", description: "Their headphones leak bangers." },
	{ emoji: "🍪", title: "Snack drawer legend", description: "Keeper of biscuits, sharer of treats." },
	{ emoji: "💡", title: "Idea of the year", description: "The suggestion that actually made a difference." },
	{ emoji: "🌟", title: "Brightened up our year", description: "The person who made the hard weeks feel lighter." },
];

export interface AwardVote {
	categoryId: string;
	nomineeId: string;
}

export interface AwardWinner {
	nomineeId: string;
	votes: number;
}

export interface AwardTally {
	/** Every nominee with the top vote count (more than one means joint winners). Empty without votes. */
	winners: AwardWinner[];
	/** Votes that counted (votes for people no longer in the party are ignored). */
	totalVotes: number;
}

/**
 * Tallies votes per category. Votes for nominees that are not in `memberIds` (for example people who
 * left the party) and for unknown categories are ignored. Joint winners are ordered by `memberIds`
 * order, so results are stable. Every category in `categoryIds` gets an entry.
 */
export function tallyAwards(
	categoryIds: readonly string[],
	votes: readonly AwardVote[],
	memberIds: readonly string[],
): Map<string, AwardTally> {
	const memberOrder = new Map(memberIds.map((id, index) => [id, index]));
	const counts = new Map<string, Map<string, number>>(categoryIds.map((id) => [id, new Map()]));
	for (const vote of votes) {
		const category = counts.get(vote.categoryId);
		if (!category || !memberOrder.has(vote.nomineeId)) continue;
		category.set(vote.nomineeId, (category.get(vote.nomineeId) ?? 0) + 1);
	}
	const tallies = new Map<string, AwardTally>();
	for (const [categoryId, nominees] of counts) {
		let top = 0;
		let total = 0;
		for (const count of nominees.values()) {
			total += count;
			top = Math.max(top, count);
		}
		const winners = top === 0 ? [] : [...nominees]
			.filter(([, count]) => count === top)
			.map(([nomineeId, count]) => ({ nomineeId, votes: count }))
			.sort((first, second) => (memberOrder.get(first.nomineeId) ?? 0) - (memberOrder.get(second.nomineeId) ?? 0));
		tallies.set(categoryId, { winners, totalVotes: total });
	}
	return tallies;
}

/** "Alex", "Alex and Sam", "Alex, Sam and Jo". */
export function joinNames(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
