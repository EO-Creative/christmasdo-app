/**
 * Secret Santa: the pure draw algorithm plus the API shapes shared by the Worker and the client.
 *
 * drawSecretSanta() turns a list of participant ids and a list of symmetric exclusions ("don't pair
 * these two", e.g. couples) into an assignment where:
 *   - everyone gives exactly one gift and receives exactly one gift,
 *   - nobody draws themselves,
 *   - no excluded pair is matched in either direction.
 *
 * It prefers a single Hamiltonian cycle (A → B → C → … → A) so the draw feels like one chain and
 * no small closed loops (A ↔ B) exist. That search is a randomised backtracking DFS with a step
 * budget; if it finds no cycle (or runs out of budget on a pathological graph) it falls back to any
 * valid assignment, found with randomised bipartite matching (Kuhn's augmenting paths), which is
 * exact: when it fails, no valid assignment exists at all and a clear reason is returned.
 *
 * Randomness comes from the injected `random` function (0 ≤ x < 1) so tests are deterministic and
 * the Worker can use a crypto-backed source ({@link cryptoRandom}).
 */

/**
 * Privacy minimums. With 3 people everyone can deduce every pair, and if someone has fewer than 3
 * people they could possibly draw, whoever set the exclusions can narrow down (or force) their match.
 */
export const SANTA_MIN_PARTICIPANTS = 4;
export const SANTA_MIN_PARTNERS = 3;
export const SANTA_WISHLIST_MAX = 1000;
export const SANTA_NOTES_MAX = 500;
export const SANTA_MAX_EXCLUSIONS = 200;
/** £1,000 in pence. */
export const SANTA_MAX_SPEND_LIMIT_PENCE = 100_000;

export interface SantaPair {
	giver: string;
	receiver: string;
}

export type SantaDrawFailureCode = "too-few" | "duplicate" | "too-constrained" | "impossible";

export type SantaDrawResult =
	| {
		ok: true;
		/** One entry per participant, in participant order of givers. */
		assignments: SantaPair[];
		/** True when the assignment is a single chain through everyone. */
		singleCycle: boolean;
	}
	| {
		ok: false;
		code: SantaDrawFailureCode;
		/** Human-readable explanation suitable for showing to the organiser. */
		reason: string;
		/** Participants involved in the problem (e.g. someone excluded from everybody). */
		participants: string[];
	};

export interface SantaDrawInput {
	participants: readonly string[];
	/** Symmetric pairs that must not be matched. Pairs naming non-participants are ignored. */
	exclusions?: readonly (readonly [string, string])[];
	/** Uniform random number in [0, 1). Defaults to Math.random (use cryptoRandom on the server). */
	random?: () => number;
	/** Work budget (loop iterations) for the single-cycle search before falling back (default 200,000). */
	cycleWorkBudget?: number;
	/** Minimum number of participants (default {@link SANTA_MIN_PARTICIPANTS}). */
	minParticipants?: number;
	/** Minimum allowed partners per participant (default {@link SANTA_MIN_PARTNERS}). */
	minPartners?: number;
	/** Optional display names used in failure reasons (defaults to the ids). */
	names?: ReadonlyMap<string, string>;
}

/** A crypto.getRandomValues-backed replacement for Math.random. */
export function cryptoRandom(): number {
	const values = crypto.getRandomValues(new Uint32Array(2));
	// 53 random bits → [0, 1)
	return ((values[0] >>> 5) * 67_108_864 + (values[1] >>> 6)) / 9_007_199_254_740_992;
}

/** Fisher–Yates shuffle (returns a new array). */
export function shuffled<T>(items: readonly T[], random: () => number): T[] {
	const copy = [...items];
	for (let index = copy.length - 1; index > 0; index--) {
		const other = Math.min(index, Math.floor(random() * (index + 1)));
		[copy[index], copy[other]] = [copy[other], copy[index]];
	}
	return copy;
}

/** Order-independent key for an exclusion pair. */
export function exclusionKey(first: string, second: string): string {
	return first < second ? `${first}|${second}` : `${second}|${first}`;
}

/** Joins names as "Ann", "Ann and Bob", "Ann, Bob and Cat". */
export function listNames(names: readonly string[]): string {
	if (names.length <= 1) return names[0] ?? "";
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Participants left with fewer than `minPartners` people they could draw (or be drawn by), given
 * the exclusions. Exclusions naming non-participants are ignored.
 */
export function underConstrainedParticipants(
	participants: readonly string[],
	exclusions: readonly (readonly [string, string])[],
	minPartners = SANTA_MIN_PARTNERS,
): string[] {
	const present = new Set(participants);
	const excludedCount = new Map<string, number>();
	const seen = new Set<string>();
	for (const [first, second] of exclusions) {
		if (first === second || !present.has(first) || !present.has(second)) continue;
		const key = exclusionKey(first, second);
		if (seen.has(key)) continue;
		seen.add(key);
		excludedCount.set(first, (excludedCount.get(first) ?? 0) + 1);
		excludedCount.set(second, (excludedCount.get(second) ?? 0) + 1);
	}
	return [...present].filter((id) => present.size - 1 - (excludedCount.get(id) ?? 0) < minPartners);
}

export function drawSecretSanta(input: SantaDrawInput): SantaDrawResult {
	const minParticipants = input.minParticipants ?? SANTA_MIN_PARTICIPANTS;
	const minPartners = Math.max(1, input.minPartners ?? SANTA_MIN_PARTNERS);
	const random = input.random ?? Math.random;
	const people = [...input.participants];
	const nameOf = (id: string) => input.names?.get(id) ?? id;

	if (new Set(people).size !== people.length) {
		const seen = new Set<string>();
		const duplicates = [...new Set(people.filter((id) => (seen.has(id) ? true : (seen.add(id), false))))];
		return { ok: false, code: "duplicate", reason: `${listNames(duplicates.map(nameOf))} appear${duplicates.length === 1 ? "s" : ""} more than once.`, participants: duplicates };
	}
	if (people.length < minParticipants) {
		return {
			ok: false,
			code: "too-few",
			reason: `Secret Santa needs at least ${minParticipants} people (${people.length} so far).`,
			participants: people,
		};
	}

	const present = new Set(people);
	const excluded = new Set<string>();
	for (const [first, second] of input.exclusions ?? []) {
		if (first !== second && present.has(first) && present.has(second)) excluded.add(exclusionKey(first, second));
	}
	const allowed = (giver: string, receiver: string) => giver !== receiver && !excluded.has(exclusionKey(giver, receiver));

	// Exclusions are symmetric, so "can give to" and "can receive from" are the same set.
	const options = new Map(people.map((id) => [id, people.filter((other) => allowed(id, other))]));
	const constrained = people.filter((id) => options.get(id)!.length < minPartners);
	if (constrained.length > 0) {
		const names = listNames(constrained.map(nameOf));
		const one = constrained.length === 1;
		return {
			ok: false,
			code: "too-constrained",
			reason: minPartners === 1
				? `${names} ${one ? "is" : "are"} excluded from everyone else, so they can’t be matched. Remove an exclusion or add more people.`
				: `To keep matches secret, everyone needs at least ${minPartners} people they could draw. ${names} ${one ? "has" : "have"} fewer. Remove an exclusion or add more people.`,
			participants: constrained,
		};
	}

	const cycle = findHamiltonianCycle(people, options, random, input.cycleWorkBudget ?? 200_000);
	if (cycle) {
		const next = new Map(cycle.map((id, index) => [id, cycle[(index + 1) % cycle.length]]));
		return { ok: true, singleCycle: true, assignments: people.map((giver) => ({ giver, receiver: next.get(giver)! })) };
	}

	const matching = findPerfectMatching(people, options, random);
	if (matching.ok) {
		const assignments = people.map((giver) => ({ giver, receiver: matching.receiverOf.get(giver)! }));
		return { ok: true, singleCycle: isSingleCycle(assignments), assignments };
	}
	const stuck = matching.stuck.map(nameOf);
	return {
		ok: false,
		code: "impossible",
		reason: `There's no way to match everyone with the current exclusions${stuck.length ? ` (${listNames(stuck)} ${stuck.length === 1 ? "has" : "have"} too few options)` : ""}. Remove an exclusion or add more people.`,
		participants: matching.stuck,
	};
}

/** True when following giver → receiver from any participant visits everyone before returning. */
export function isSingleCycle(assignments: readonly SantaPair[]): boolean {
	if (assignments.length === 0) return false;
	const next = new Map(assignments.map((pair) => [pair.giver, pair.receiver]));
	let current = assignments[0].giver;
	for (let step = 1; step <= assignments.length; step++) {
		const following = next.get(current);
		if (following === undefined) return false;
		current = following;
		if (current === assignments[0].giver) return step === assignments.length;
	}
	return false;
}

/**
 * Checks that `assignments` is a valid draw for the participants and exclusions. Returns an error
 * message, or undefined when valid. Used by tests and as a server-side safety net.
 */
export function validateAssignments(
	participants: readonly string[],
	exclusions: readonly (readonly [string, string])[],
	assignments: readonly SantaPair[],
): string | undefined {
	const people = new Set(participants);
	const excluded = new Set(exclusions.map(([first, second]) => exclusionKey(first, second)));
	const givers = new Set<string>();
	const receivers = new Set<string>();
	for (const { giver, receiver } of assignments) {
		if (!people.has(giver) || !people.has(receiver)) return `Unknown participant in ${giver} → ${receiver}.`;
		if (giver === receiver) return `${giver} drew themselves.`;
		if (excluded.has(exclusionKey(giver, receiver))) return `${giver} → ${receiver} is excluded.`;
		if (givers.has(giver)) return `${giver} gives twice.`;
		if (receivers.has(receiver)) return `${receiver} receives twice.`;
		givers.add(giver);
		receivers.add(receiver);
	}
	if (givers.size !== people.size || receivers.size !== people.size) return "Not everyone is matched.";
	return undefined;
}

/** True when every participant can reach every other through allowed pairs. */
function isConnected(people: readonly string[], options: ReadonlyMap<string, readonly string[]>): boolean {
	const seen = new Set([people[0]]);
	const queue = [people[0]];
	while (queue.length > 0) {
		for (const other of options.get(queue.pop()!)!) {
			if (!seen.has(other)) {
				seen.add(other);
				queue.push(other);
			}
		}
	}
	return seen.size === people.length;
}

/**
 * Randomised backtracking search for a Hamiltonian cycle. Returns undefined when none exists or the
 * work budget (roughly, neighbour inspections) runs out, so the draw stays fast on any input.
 */
function findHamiltonianCycle(
	people: readonly string[],
	options: ReadonlyMap<string, readonly string[]>,
	random: () => number,
	budget: number,
): string[] | undefined {
	const total = people.length;
	if (!isConnected(people, options)) return undefined;
	const start = people[Math.min(total - 1, Math.floor(random() * total))];
	const path = [start];
	const visited = new Set<string>();
	// Number of unvisited allowed partners of each node, maintained incrementally.
	const freeDegree = new Map(people.map((id) => [id, options.get(id)!.length]));
	let work = 0;

	const visit = (id: string) => {
		visited.add(id);
		for (const other of options.get(id)!) freeDegree.set(other, freeDegree.get(other)! - 1);
		work += options.get(id)!.length;
	};
	const unvisit = (id: string) => {
		visited.delete(id);
		for (const other of options.get(id)!) freeDegree.set(other, freeDegree.get(other)! + 1);
		work += options.get(id)!.length;
	};
	visit(start);

	/**
	 * Necessary condition: every unvisited node still needs a predecessor and a successor, so it
	 * must have at least two allowed links among the unvisited nodes, the path's start and its tail.
	 */
	const canStillFinish = (tail: string): boolean => {
		for (const id of people) {
			work++;
			if (visited.has(id)) continue;
			let links = freeDegree.get(id)!;
			if (links >= 2) continue;
			const partners = options.get(id)!;
			if (partners.includes(start)) links++;
			if (tail !== start && partners.includes(tail)) links++;
			work += partners.length;
			if (links < 2) return false;
		}
		return true;
	};

	const extend = (): boolean => {
		const tail = path[path.length - 1];
		if (path.length === total) return options.get(tail)!.includes(start);
		if (work > budget || !canStillFinish(tail)) return false;
		const next = options.get(tail)!.filter((id) => !visited.has(id));
		work += next.length;
		// Most constrained first (Warnsdorff's heuristic), random among ties.
		const candidates = shuffled(next, random).sort((first, second) => freeDegree.get(first)! - freeDegree.get(second)!);
		for (const candidate of candidates) {
			path.push(candidate);
			visit(candidate);
			if (extend()) return true;
			path.pop();
			unvisit(candidate);
			if (work > budget) return false;
		}
		return false;
	};

	return extend() ? path : undefined;
}

/** Randomised Kuhn's algorithm for a perfect giver → receiver matching. */
function findPerfectMatching(
	people: readonly string[],
	options: ReadonlyMap<string, readonly string[]>,
	random: () => number,
): { ok: true; receiverOf: Map<string, string> } | { ok: false; stuck: string[] } {
	const giverOf = new Map<string, string>();
	const shuffledOptions = new Map(people.map((id) => [id, shuffled(options.get(id)!, random)]));

	const augment = (giver: string, seen: Set<string>): boolean => {
		for (const receiver of shuffledOptions.get(giver)!) {
			if (seen.has(receiver)) continue;
			seen.add(receiver);
			const current = giverOf.get(receiver);
			if (current === undefined || augment(current, seen)) {
				giverOf.set(receiver, giver);
				return true;
			}
		}
		return false;
	};

	const stuck: string[] = [];
	for (const giver of shuffled(people, random)) {
		if (!augment(giver, new Set())) stuck.push(giver);
	}
	if (stuck.length > 0) return { ok: false, stuck: people.filter((id) => stuck.includes(id)) };
	const receiverOf = new Map<string, string>();
	for (const [receiver, giver] of giverOf) receiverOf.set(giver, receiver);
	return { ok: true, receiverOf };
}

/* ---------- API shapes (GET /api/parties/:partyId/santa) ---------- */

export type SantaStatus = "open" | "drawn";

export interface SantaSettingsDto {
	spendLimitPence: number | null;
	exchangeDate: string | null;
	notes: string | null;
	status: SantaStatus;
	drawnAt: number | null;
	/** How many times names have been drawn (resets included), shown to everyone for transparency. */
	drawCount: number;
	/** When names were last drawn, even if the draw was later reset. */
	lastDrawnAt: number | null;
}

export interface SantaParticipantDto {
	memberId: string;
	name: string;
	hasWishlist: boolean;
	joinedAt: number;
}

/** The caller's own match. Details appear only after they deliberately unwrap it (POST /reveal). */
export type SantaMatchDto =
	| { revealed: false }
	| { revealed: true; receiverId: string; receiverName: string; receiverWishlist: string | null; revealedAt: number };

export interface SantaExclusionDto {
	memberA: string;
	memberB: string;
}

/** Organiser-only: who has opened their match. Never contains who drew whom. */
export interface SantaProgressDto {
	revealedCount: number;
	total: number;
	/** Who hasn't opened their own match yet; null when the draw is broken (to avoid leaking pairs). */
	notRevealed: { memberId: string; name: string }[] | null;
}

export interface SantaStateDto {
	settings: SantaSettingsDto;
	participants: SantaParticipantDto[];
	/** Whether the caller is taking part, and their own wishlist. */
	me: { participating: boolean; wishlist: string | null };
	/** Only when drawn and the caller is a participant. Null when their match no longer exists. */
	myMatch: SantaMatchDto | null;
	/** True when the draw no longer covers every participant (should not happen; members in a draw can't be deleted). */
	drawBroken: boolean;
	/** "Keep apart" pairs. Visible to everyone, so nobody can quietly steer the draw. */
	exclusions: SantaExclusionDto[];
	/** Organiser only, once drawn (otherwise null). */
	progress: SantaProgressDto | null;
	/**
	 * Party members who aren't on the app yet (organiser-added guests nobody has claimed). They can't
	 * see a match, so they can't be added until they join from their own device.
	 */
	offAppMemberIds: string[];
}
