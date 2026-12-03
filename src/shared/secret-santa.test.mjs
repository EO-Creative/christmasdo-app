import assert from "node:assert/strict";
import { test } from "node:test";
import {
	cryptoRandom, drawSecretSanta as drawWithDefaults, exclusionKey, isSingleCycle, listNames, shuffled,
	underConstrainedParticipants, validateAssignments,
} from "./secret-santa.ts";

/**
 * Most tests exercise the raw algorithm on small graphs, so they relax the privacy minimums
 * (4 people, 3 options each); the defaults have their own tests below.
 */
const drawSecretSanta = (input) => drawWithDefaults({ minParticipants: 3, minPartners: 1, ...input });

/** Small deterministic PRNG so failures are reproducible. */
function seeded(seed) {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let value = state;
		value = Math.imul(value ^ (value >>> 15), value | 1);
		value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
		return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
	};
}

const people = (count) => Array.from({ length: count }, (_, index) => `p${index}`);

function* permutations(items) {
	if (items.length <= 1) {
		yield [...items];
		return;
	}
	for (let index = 0; index < items.length; index++) {
		const rest = [...items.slice(0, index), ...items.slice(index + 1)];
		for (const tail of permutations(rest)) yield [items[index], ...tail];
	}
}

/** Brute force: does any valid assignment / any single-cycle assignment exist? */
function bruteForce(participants, exclusions) {
	const excluded = new Set(exclusions.map(([a, b]) => exclusionKey(a, b)));
	let anyValid = false;
	let anyCycle = false;
	for (const receivers of permutations(participants)) {
		const assignments = participants.map((giver, index) => ({ giver, receiver: receivers[index] }));
		if (assignments.some(({ giver, receiver }) => giver === receiver || excluded.has(exclusionKey(giver, receiver)))) continue;
		anyValid = true;
		if (isSingleCycle(assignments)) {
			anyCycle = true;
			break;
		}
	}
	return { anyValid, anyCycle };
}

test("by default needs at least four participants (with three, everyone could deduce every pair)", () => {
	for (const count of [0, 1, 2, 3]) {
		const result = drawWithDefaults({ participants: people(count), random: seeded(1) });
		assert.equal(result.ok, false);
		assert.equal(result.code, "too-few");
		assert.match(result.reason, /at least 4/);
	}
	assert.equal(drawWithDefaults({ participants: people(4), random: seeded(1) }).ok, true);
});

test("by default everyone needs at least three possible matches", () => {
	const names = new Map([["a", "Priya"], ["b", "Sam"], ["c", "Tom"], ["d", "Uma"], ["e", "Vic"]]);
	const participants = ["a", "b", "c", "d", "e"];
	assert.equal(drawWithDefaults({ participants, exclusions: [["a", "b"]], random: seeded(2) }).ok, true);
	const squeezed = drawWithDefaults({ participants, exclusions: [["a", "b"], ["a", "c"]], names, random: seeded(2) });
	assert.equal(squeezed.ok, false);
	assert.equal(squeezed.code, "too-constrained");
	assert.deepEqual(squeezed.participants, ["a"]);
	assert.match(squeezed.reason, /at least 3 people they could draw\. Priya has fewer/);
});

test("underConstrainedParticipants counts options among current participants only", () => {
	const participants = ["a", "b", "c", "d", "e"];
	assert.deepEqual(underConstrainedParticipants(participants, []), []);
	assert.deepEqual(underConstrainedParticipants(participants, [["a", "b"], ["b", "a"]]), [], "duplicates count once");
	assert.deepEqual(underConstrainedParticipants(participants, [["a", "b"], ["c", "a"]]), ["a"]);
	assert.deepEqual(underConstrainedParticipants(participants, [["a", "x"], ["a", "y"], ["a", "a"]]), [], "non-participants ignored");
	assert.deepEqual(underConstrainedParticipants(["a", "b", "c", "d"], [["a", "b"]]), ["a", "b"]);
	assert.deepEqual(underConstrainedParticipants(["a", "b", "c"], []), ["a", "b", "c"]);
	assert.deepEqual(underConstrainedParticipants(["a", "b", "c"], [], 2), []);
});

test("rejects duplicate participants", () => {
	const result = drawSecretSanta({ participants: ["a", "b", "a", "c"], random: seeded(1) });
	assert.equal(result.ok, false);
	assert.equal(result.code, "duplicate");
	assert.deepEqual(result.participants, ["a"]);
});

test("three people with no exclusions always form one chain", () => {
	for (let seed = 0; seed < 50; seed++) {
		const result = drawSecretSanta({ participants: ["a", "b", "c"], random: seeded(seed) });
		assert.equal(result.ok, true);
		assert.equal(result.singleCycle, true);
		assert.equal(validateAssignments(["a", "b", "c"], [], result.assignments), undefined);
		assert.deepEqual(result.assignments.map((pair) => pair.giver), ["a", "b", "c"], "one entry per giver in input order");
	}
});

test("couples are never matched, in either direction", () => {
	const participants = ["ann", "bob", "cat", "dan", "eve", "fay"];
	const exclusions = [["ann", "bob"], ["cat", "dan"], ["eve", "fay"]];
	for (let seed = 0; seed < 200; seed++) {
		const result = drawSecretSanta({ participants, exclusions, random: seeded(seed) });
		assert.equal(result.ok, true);
		assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
		assert.equal(result.singleCycle, true);
		assert.ok(isSingleCycle(result.assignments));
	}
});

test("reports someone excluded from everyone by name", () => {
	const names = new Map([["a", "Priya"], ["b", "Sam"], ["c", "Tom"], ["d", "Uma"]]);
	const result = drawSecretSanta({
		participants: ["a", "b", "c", "d"],
		exclusions: [["a", "b"], ["c", "a"], ["a", "d"]],
		names,
		random: seeded(3),
	});
	assert.equal(result.ok, false);
	assert.equal(result.code, "too-constrained");
	assert.deepEqual(result.participants, ["a"]);
	assert.match(result.reason, /Priya is excluded from everyone else/);
});

test("detects impossible draws that are not obviously isolated", () => {
	// a and b may only give to c, but c can only receive one gift.
	const result = drawSecretSanta({ participants: ["a", "b", "c"], exclusions: [["a", "b"]], random: seeded(1) });
	assert.equal(result.ok, false);
	assert.equal(result.code, "impossible");
	assert.match(result.reason, /no way to match everyone/);
	assert.ok(result.participants.length >= 1);
});

test("falls back to a valid non-chain assignment when no single chain exists", () => {
	// Two teams that must not swap with each other: no chain through all six exists.
	const participants = ["a", "b", "c", "x", "y", "z"];
	const exclusions = [];
	for (const first of ["a", "b", "c"]) for (const second of ["x", "y", "z"]) exclusions.push([first, second]);
	for (let seed = 0; seed < 30; seed++) {
		const result = drawSecretSanta({ participants, exclusions, random: seeded(seed) });
		assert.equal(result.ok, true);
		assert.equal(result.singleCycle, false);
		assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
	}
});

test("a connected graph without a Hamiltonian cycle still gets a valid draw", () => {
	// Star-ish: hub h is the only link between two triangles {a,b,c} and {x,y,z} (h joins a and x).
	const participants = ["h", "a", "b", "c", "x", "y", "z"];
	const allowedPairs = new Set(["a|b", "a|c", "b|c", "x|y", "x|z", "y|z", "a|h", "h|x"].map((key) => key));
	const exclusions = [];
	for (let i = 0; i < participants.length; i++) {
		for (let j = i + 1; j < participants.length; j++) {
			if (!allowedPairs.has(exclusionKey(participants[i], participants[j]))) exclusions.push([participants[i], participants[j]]);
		}
	}
	const expected = bruteForce(participants, exclusions);
	const result = drawSecretSanta({ participants, exclusions, random: seeded(9) });
	assert.equal(result.ok, expected.anyValid);
	if (result.ok) {
		assert.equal(result.singleCycle, expected.anyCycle);
		assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
	}
});

test("matches brute force on hundreds of random small cases", () => {
	const random = seeded(2026);
	let impossible = 0;
	let fallback = 0;
	for (let round = 0; round < 400; round++) {
		const count = 3 + Math.floor(random() * 5); // 3..7
		const participants = people(count);
		const exclusions = [];
		for (let i = 0; i < count; i++) {
			for (let j = i + 1; j < count; j++) if (random() < 0.4) exclusions.push([participants[i], participants[j]]);
		}
		const expected = bruteForce(participants, exclusions);
		const result = drawSecretSanta({ participants, exclusions, random: seeded(round) });
		assert.equal(result.ok, expected.anyValid, `round ${round}: ${JSON.stringify(exclusions)}`);
		if (result.ok) {
			assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
			assert.equal(result.singleCycle, expected.anyCycle, `round ${round}: should prefer a single chain`);
			assert.equal(isSingleCycle(result.assignments), result.singleCycle);
			if (!result.singleCycle) fallback++;
		} else {
			impossible++;
			assert.ok(["too-constrained", "impossible"].includes(result.code));
		}
	}
	assert.ok(impossible > 0 && fallback > 0, "the random cases exercise every branch");
});

test("every chain is reachable (the draw is not biased to one order)", () => {
	const seen = new Set();
	for (let seed = 0; seed < 400; seed++) {
		const result = drawSecretSanta({ participants: ["a", "b", "c", "d"], random: seeded(seed) });
		const next = new Map(result.assignments.map((pair) => [pair.giver, pair.receiver]));
		let chain = "a";
		for (let current = next.get("a"); current !== "a"; current = next.get(current)) chain += current;
		seen.add(chain);
	}
	assert.equal(seen.size, 6, `saw ${[...seen].join(", ")}`); // (4-1)! directed cycles
});

test("ignores exclusions naming non-participants or the same person twice", () => {
	const result = drawSecretSanta({
		participants: ["a", "b", "c"],
		exclusions: [["a", "zz"], ["b", "b"], ["yy", "xx"]],
		random: seeded(4),
	});
	assert.equal(result.ok, true);
	assert.equal(result.singleCycle, true);
});

test("large parties draw quickly, with or without awkward exclusions", () => {
	const participants = people(200);
	const random = seeded(77);
	const exclusions = [];
	for (let index = 0; index < 200; index++) {
		const first = participants[Math.floor(random() * 200)];
		const second = participants[Math.floor(random() * 200)];
		exclusions.push([first, second]);
	}
	let started = performance.now();
	const result = drawSecretSanta({ participants, exclusions, random: seeded(5) });
	assert.equal(result.ok, true);
	assert.equal(result.singleCycle, true);
	assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
	assert.ok(performance.now() - started < 1000);

	// Two 100-person teams that may not cross: no chain exists; the fallback must stay fast.
	const split = [];
	for (let i = 0; i < 100; i++) for (let j = 100; j < 200; j++) split.push([participants[i], participants[j]]);
	started = performance.now();
	const fallback = drawSecretSanta({ participants, exclusions: split, random: seeded(6) });
	assert.equal(fallback.ok, true);
	assert.equal(fallback.singleCycle, false);
	assert.equal(validateAssignments(participants, split, fallback.assignments), undefined);
	assert.ok(performance.now() - started < 2000);
});

test("a tiny work budget still yields a valid draw via the fallback", () => {
	const participants = people(30);
	const result = drawSecretSanta({ participants, random: seeded(8), cycleWorkBudget: 0 });
	assert.equal(result.ok, true);
	assert.equal(validateAssignments(participants, [], result.assignments), undefined);
});

test("a bridge-person topology (no chain exists) stays within the CPU budget", () => {
	// Two 100-person cliques that may only meet through one bridge person: the bridge is a cut
	// vertex, so no single chain exists and the search must give up quickly and fall back.
	const participants = people(201);
	const bridge = participants[200];
	const exclusions = [];
	for (let i = 0; i < 100; i++) for (let j = 100; j < 200; j++) exclusions.push([participants[i], participants[j]]);
	// Wall-clock time is noisy while other test files run in parallel, so bound the fastest run.
	let fastest = Infinity;
	for (let seed = 0; seed < 5; seed++) {
		const started = performance.now();
		const result = drawWithDefaults({ participants, exclusions, random: seeded(seed) });
		fastest = Math.min(fastest, performance.now() - started);
		assert.equal(result.ok, true);
		assert.equal(result.singleCycle, false);
		assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
		assert.ok(result.assignments.some((pair) => pair.giver === bridge));
	}
	assert.ok(fastest < 60, `fastest draw took ${fastest.toFixed(1)}ms`);
});

test("the work budget bounds worst-case search time", () => {
	const participants = people(200);
	const random = seeded(99);
	// Sparse random graph: hard for Hamiltonian search, but a matching exists.
	const exclusions = [];
	for (let i = 0; i < 200; i++) {
		for (let j = i + 1; j < 200; j++) if (random() < 0.9) exclusions.push([participants[i], participants[j]]);
	}
	const started = performance.now();
	const result = drawSecretSanta({ participants, exclusions, random: seeded(1) });
	assert.ok(performance.now() - started < 150, "bounded");
	if (result.ok) assert.equal(validateAssignments(participants, exclusions, result.assignments), undefined);
});

test("validateAssignments catches every kind of bad draw", () => {
	const participants = ["a", "b", "c"];
	assert.equal(validateAssignments(participants, [], [{ giver: "a", receiver: "b" }, { giver: "b", receiver: "c" }, { giver: "c", receiver: "a" }]), undefined);
	assert.match(validateAssignments(participants, [], [{ giver: "a", receiver: "a" }]), /themselves/);
	assert.match(validateAssignments(participants, [["a", "b"]], [{ giver: "b", receiver: "a" }]), /excluded/);
	assert.match(validateAssignments(participants, [], [{ giver: "a", receiver: "b" }, { giver: "a", receiver: "c" }]), /gives twice/);
	assert.match(validateAssignments(participants, [], [{ giver: "a", receiver: "b" }, { giver: "c", receiver: "b" }]), /receives twice/);
	assert.match(validateAssignments(participants, [], [{ giver: "a", receiver: "b" }]), /Not everyone/);
	assert.match(validateAssignments(participants, [], [{ giver: "a", receiver: "q" }]), /Unknown/);
});

test("isSingleCycle distinguishes one chain from several loops", () => {
	assert.equal(isSingleCycle([{ giver: "a", receiver: "b" }, { giver: "b", receiver: "c" }, { giver: "c", receiver: "a" }]), true);
	assert.equal(isSingleCycle([
		{ giver: "a", receiver: "b" }, { giver: "b", receiver: "a" }, { giver: "c", receiver: "d" }, { giver: "d", receiver: "c" },
	]), false);
	assert.equal(isSingleCycle([]), false);
	assert.equal(isSingleCycle([{ giver: "a", receiver: "b" }]), false);
});

test("helpers: crypto RNG range, shuffle, names and exclusion keys", () => {
	for (let index = 0; index < 1000; index++) {
		const value = cryptoRandom();
		assert.ok(value >= 0 && value < 1);
	}
	const items = [1, 2, 3, 4, 5];
	const mixed = shuffled(items, seeded(1));
	assert.deepEqual([...mixed].sort(), items);
	assert.deepEqual(items, [1, 2, 3, 4, 5], "does not mutate");
	assert.deepEqual(shuffled(items, () => 0.999999999), shuffled(items, () => 0.999999999));
	assert.equal(listNames([]), "");
	assert.equal(listNames(["Ann"]), "Ann");
	assert.equal(listNames(["Ann", "Bob"]), "Ann and Bob");
	assert.equal(listNames(["Ann", "Bob", "Cat"]), "Ann, Bob and Cat");
	assert.equal(exclusionKey("b", "a"), exclusionKey("a", "b"));
});
