import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { joinNames } from "../../shared/awards.ts";
import { useMediaQuery } from "../lib/hooks";
import type { AwardCategory } from "./awards-api";
import { Confetti } from "./Confetti";

type Stage = "sealed" | "drumroll" | "open";

const DRUMROLL_MS = 1800;

/** What the envelope says, in words (also announced to screen readers). */
function winnerSentence(category: AwardCategory): string {
	const winners = category.result?.winners ?? [];
	if (winners.length === 0) return "No votes for this one. It remains a festive mystery.";
	const votes = winners[0].votes;
	const count = `${votes} ${votes === 1 ? "vote" : "votes"}`;
	if (winners.length === 1) return `${winners[0].name}, with ${count}.`;
	return `It’s a tie! ${joinNames(winners.map((winner) => winner.name))}, with ${count} each.`;
}

/**
 * "Awards night": a full-screen, screen-share friendly reveal. One award at a time: drumroll, the
 * envelope opens, confetti. Arrow keys move between awards, Escape closes.
 */
export function AwardsNight({ categories, onClose }: { categories: AwardCategory[]; onClose: () => void }) {
	const dialogRef = useRef<HTMLDialogElement>(null);
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [index, setIndex] = useState(0);
	const [stages, setStages] = useState<Record<string, Stage>>({});
	const [burst, setBurst] = useState(0);
	/** Drumroll timers, one per award; they keep running if the presenter moves on and are only cancelled on unmount. */
	const timers = useRef(new Set<number>());
	const nextRef = useRef<HTMLButtonElement>(null);

	const category = categories[Math.min(index, categories.length - 1)];
	const stage: Stage = (category && stages[category.id]) || "sealed";
	const currentId = useRef(category?.id);
	useEffect(() => {
		currentId.current = category?.id;
	}, [category?.id]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog && !dialog.open) dialog.showModal();
		const pending = timers.current;
		return () => {
			pending.forEach((timer) => window.clearTimeout(timer));
			pending.clear();
		};
	}, []);

	// Once the envelope opens, move focus to "Next" so the presenter can keep going from the keyboard.
	useEffect(() => {
		if (stage === "open") nextRef.current?.focus();
	}, [stage]);

	const go = (next: number) => setIndex(Math.max(0, Math.min(categories.length - 1, next)));

	const open = () => {
		if (!category || stage !== "sealed") return;
		const id = category.id;
		const finish = () => {
			setStages((current) => ({ ...current, [id]: "open" }));
			// Confetti only if this award is still on screen.
			if (!reducedMotion && currentId.current === id) setBurst((value) => value + 1);
		};
		if (reducedMotion) {
			finish();
			return;
		}
		setStages((current) => ({ ...current, [id]: "drumroll" }));
		const timer = window.setTimeout(() => {
			timers.current.delete(timer);
			finish();
		}, DRUMROLL_MS);
		timers.current.add(timer);
	};

	const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
		const target = event.target as HTMLElement;
		if (target.tagName === "BUTTON" && (event.key === " " || event.key === "Enter")) return;
		if (event.key === "ArrowRight" || event.key === "PageDown") {
			event.preventDefault();
			go(index + 1);
		} else if (event.key === "ArrowLeft" || event.key === "PageUp") {
			event.preventDefault();
			go(index - 1);
		}
	};

	const toggleFullscreen = () => {
		const dialog = dialogRef.current;
		if (!dialog) return;
		if (document.fullscreenElement) void document.exitFullscreen();
		else void dialog.requestFullscreen?.().catch(() => undefined);
	};

	if (!category) return null;
	const isLast = index === categories.length - 1;

	return (
		<dialog ref={dialogRef} className="fun-night" aria-labelledby="fun-night-title" onKeyDown={onKeyDown}
			onClose={onClose} onCancel={(event) => { event.preventDefault(); dialogRef.current?.close(); }}>
			{!reducedMotion && <Confetti burst={burst} />}
			<div className="fun-night-bar">
				<p className="fun-night-progress">Award {index + 1} of {categories.length}</p>
				<div className="cluster">
					{typeof document !== "undefined" && document.fullscreenEnabled && (
						<button type="button" className="btn btn-ghost btn-sm fun-night-ghost" onClick={toggleFullscreen}>Full screen</button>
					)}
					<button type="button" className="btn btn-secondary btn-sm" onClick={() => dialogRef.current?.close()}>Close</button>
				</div>
			</div>

			<div className="fun-night-stage">
				<p className="eyebrow fun-night-eyebrow">And the award for…</p>
				<h2 id="fun-night-title" className="fun-night-title">
					<span className="fun-night-emoji" aria-hidden="true">{category.emoji}</span>
					{category.title}
				</h2>
				{category.description && <p className="fun-night-description">{category.description}</p>}

				<div className={`fun-envelope fun-envelope-${stage}`} aria-hidden="true">
					<div className="fun-envelope-card">
						{stage === "open" && (
							<>
								<span className="fun-envelope-label">goes to</span>
								<span className="fun-envelope-winner">
									{category.result?.winners.length ? joinNames(category.result.winners.map((winner) => winner.name)) : "Nobody (yet)!"}
								</span>
								{category.result && category.result.winners.length > 0 && (
									<span className="fun-envelope-votes">
										{category.result.winners.length > 1 && "Joint winners · "}
										{category.result.winners[0].votes} {category.result.winners[0].votes === 1 ? "vote" : "votes"}
									</span>
								)}
							</>
						)}
					</div>
					<div className="fun-envelope-flap" />
					<div className="fun-envelope-front" />
					<span className="fun-envelope-seal">🏆</span>
				</div>

				<p className="visually-hidden" role="status" aria-live="assertive">
					{stage === "drumroll" ? "Drumroll…" : stage === "open" ? `${category.title}: ${winnerSentence(category)}` : ""}
				</p>

				<div className="fun-night-actions">
					{stage === "open" ? <p className="fun-night-sentence">{winnerSentence(category)}</p> : (
						<button key={category.id} type="button" className="btn btn-festive btn-lg fun-drumroll" onClick={open} autoFocus
							aria-disabled={stage === "drumroll"}>
							<span aria-hidden="true">🥁</span> {stage === "drumroll" ? "Drrrrrrrr…" : "Drumroll, please"}
						</button>
					)}
				</div>
			</div>

			<div className="fun-night-nav">
				<button type="button" className="btn btn-secondary" onClick={() => go(index - 1)} disabled={index === 0}>
					<span aria-hidden="true">←</span> Previous
				</button>
				{isLast ? (
					<button ref={nextRef} type="button" className="btn btn-primary" onClick={() => dialogRef.current?.close()}>
						Finish <span aria-hidden="true">🎉</span>
					</button>
				) : (
					<button ref={nextRef} type="button" className="btn btn-primary" onClick={() => go(index + 1)}>
						Next award <span aria-hidden="true">→</span>
					</button>
				)}
			</div>
		</dialog>
	);
}
