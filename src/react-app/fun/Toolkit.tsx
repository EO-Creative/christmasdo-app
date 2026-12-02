import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import type { PartyMember } from "../party/types";
import { CRACKER_JOKES, ICEBREAKERS, WOULD_YOU_RATHER } from "./content";

/** Unbiased random integer in [0, max). */
function randomIndex(max: number): number {
	if (max <= 1) return 0;
	const limit = Math.floor(0x1_0000_0000 / max) * max;
	const buffer = new Uint32Array(1);
	do crypto.getRandomValues(buffer); while (buffer[0] >= limit);
	return buffer[0] % max;
}

/** A shuffled order of indexes 0..length-1 (Fisher–Yates). */
function shuffledIndexes(length: number): number[] {
	const order = Array.from({ length }, (_, index) => index);
	for (let index = order.length - 1; index > 0; index--) {
		const swap = randomIndex(index + 1);
		[order[index], order[swap]] = [order[swap], order[index]];
	}
	return order;
}

/** Walks through a list in a random order without repeats until every item has been seen. */
function useShuffledDeck(length: number) {
	const [deck, setDeck] = useState(() => ({ order: shuffledIndexes(length), position: 0 }));
	const next = () => setDeck((current) => current.position + 1 < current.order.length
		? { ...current, position: current.position + 1 }
		: { order: shuffledIndexes(length), position: 0 });
	return { index: deck.order[deck.position] ?? 0, next, seen: deck.position + 1 };
}

export function Toolkit() {
	return (
		<div className="fun-toolkit">
			<CrackerJokes />
			<Prompts />
			<RoundPicker />
		</div>
	);
}

function CrackerJokes() {
	const { index, next, seen } = useShuffledDeck(CRACKER_JOKES.length);
	const [revealed, setRevealed] = useState(false);
	const joke = CRACKER_JOKES[index];

	return (
		<section className="card fun-tool" aria-labelledby="fun-jokes-heading">
			<div className="card-header">
				<h2 id="fun-jokes-heading"><span aria-hidden="true">🎉</span> Cracker jokes</h2>
				<span className="fun-count">{seen} / {CRACKER_JOKES.length}</span>
			</div>
			<div className="fun-joke">
				<p className="fun-joke-question">{joke.question}</p>
				<p className="fun-joke-punchline" aria-live="polite">
					{revealed ? joke.punchline : <span className="fun-joke-hidden">Tap to reveal…</span>}
				</p>
			</div>
			<div className="cluster">
				<button type="button" className="btn btn-festive" onClick={() => setRevealed((value) => !value)}>
					{revealed ? "Hide punchline" : "Reveal punchline"}
				</button>
				<button type="button" className="btn btn-secondary" onClick={() => { next(); setRevealed(false); }}>
					<span aria-hidden="true">🧨</span> Pull another cracker
				</button>
			</div>
		</section>
	);
}

type PromptKind = "icebreaker" | "rather";

function Prompts() {
	const [kind, setKind] = useState<PromptKind>("icebreaker");
	const icebreakers = useShuffledDeck(ICEBREAKERS.length);
	const rather = useShuffledDeck(WOULD_YOU_RATHER.length);
	const deck = kind === "icebreaker" ? icebreakers : rather;
	const prompt = kind === "icebreaker" ? ICEBREAKERS[icebreakers.index] : WOULD_YOU_RATHER[rather.index];

	return (
		<section className="card fun-tool" aria-labelledby="fun-prompts-heading">
			<div className="card-header">
				<h2 id="fun-prompts-heading"><span aria-hidden="true">💬</span> Conversation starters</h2>
			</div>
			<div className="fun-toggle" role="group" aria-label="Prompt type">
				<button type="button" aria-pressed={kind === "icebreaker"} onClick={() => setKind("icebreaker")}>Icebreakers</button>
				<button type="button" aria-pressed={kind === "rather"} onClick={() => setKind("rather")}>Would you rather…</button>
			</div>
			<p className="fun-prompt" aria-live="polite">{prompt}</p>
			<button type="button" className="btn btn-secondary" onClick={deck.next}>Next question <span aria-hidden="true">→</span></button>
		</section>
	);
}

const SPIN_MS = 2200;

function RoundPicker() {
	const { members, me } = usePartyContext();
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
	const [display, setDisplay] = useState<string>();
	const [winner, setWinner] = useState<PartyMember>();
	const [spinning, setSpinning] = useState(false);
	const timers = useRef<number[]>([]);
	const pool = useMemo(() => members.filter((member) => !excluded.has(member.id)), [members, excluded]);

	useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

	const toggle = (id: string) => setExcluded((current) => {
		const next = new Set(current);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		return next;
	});

	const spin = () => {
		if (pool.length === 0 || spinning) return;
		const chosen = pool[randomIndex(pool.length)];
		setWinner(undefined);
		if (reducedMotion || pool.length === 1) {
			setDisplay(chosen.name);
			setWinner(chosen);
			return;
		}
		setSpinning(true);
		// Flick through names, slowing down (ease-out), and land on the chosen one.
		const steps = 18;
		let elapsed = 0;
		for (let step = 0; step < steps; step++) {
			const progress = (step + 1) / steps;
			elapsed = Math.round(SPIN_MS * (1 - (1 - progress) ** 2));
			const name = step === steps - 1 ? chosen.name : pool[randomIndex(pool.length)].name;
			timers.current.push(window.setTimeout(() => setDisplay(name), elapsed));
		}
		timers.current.push(window.setTimeout(() => {
			setWinner(chosen);
			setSpinning(false);
			timers.current = [];
		}, elapsed + 150));
	};

	return (
		<section className="card fun-tool fun-picker" aria-labelledby="fun-picker-heading">
			<div className="card-header">
				<h2 id="fun-picker-heading"><span aria-hidden="true">🎲</span> Who goes next?</h2>
			</div>
			<p className="card-lead fun-picker-lead">Let fate choose who picks the next song, starts the quiz or pulls the next cracker.</p>
			<div className={spinning ? "fun-picker-window fun-picker-spinning" : winner ? "fun-picker-window fun-picker-done" : "fun-picker-window"} aria-hidden="true">
				<span>{display ?? "?"}</span>
			</div>
			<p className="fun-picker-result" role="status" aria-live="polite">
				{winner ? <>It’s <strong>{winner.name}</strong>{winner.id === me?.id ? " (that’s you!)" : ""}. Over to you! <span aria-hidden="true">🎉</span></> : spinning ? "Spinning…" : ""}
			</p>
			<button type="button" className="btn btn-festive btn-block" onClick={spin} disabled={spinning || pool.length === 0}>
				{spinning ? "Spinning…" : winner ? "Spin again" : "Spin the wheel"}
			</button>
			<details className="fun-picker-people">
				<summary>Who’s in the draw? ({pool.length} of {members.length})</summary>
				<ul>
					{members.map((member) => (
						<li key={member.id}>
							<label>
								<input type="checkbox" checked={!excluded.has(member.id)} onChange={() => toggle(member.id)} disabled={spinning} />
								{member.name}
							</label>
						</li>
					))}
				</ul>
			</details>
		</section>
	);
}
