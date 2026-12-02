import { useEffect, useRef, useState } from "react";
import type { SantaSettingsDto, SantaStateDto } from "../../shared/secret-santa.ts";
import { errorMessage } from "../lib/api";
import { formatLongDate, formatMoney, initials } from "../lib/format";
import { useMediaQuery } from "../lib/hooks";
import { usePartyContext } from "../party/party-context";
import { avatarVariant } from "./use-santa";

const UNWRAP_MS = 1100;

interface SantaRevealProps {
	state: SantaStateDto;
	reveal: () => Promise<SantaStateDto>;
}

/**
 * The reveal moment. Unopened: a wrapped gift you tap to unwrap (POST /reveal). Opened: the match
 * card, which can be re-wrapped locally ("Hide") so it isn't left on screen at the office.
 */
export function SantaReveal({ state, reveal }: SantaRevealProps) {
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const match = state.myMatch;
	const [phase, setPhase] = useState<"idle" | "opening" | "shown">("idle");
	const [hidden, setHidden] = useState(false);
	const [error, setError] = useState("");
	const headingRef = useRef<HTMLHeadingElement>(null);

	useEffect(() => {
		if (phase === "shown") headingRef.current?.focus();
	}, [phase]);

	if (!match) {
		return (
			<section className="card santa-reveal santa-reveal-missing" aria-labelledby="santa-reveal-heading">
				<h2 id="santa-reveal-heading">Your match has left the party</h2>
				<p className="card-lead">Someone left after the names were drawn, so the chain is broken. The organiser can reset and redraw in a click.</p>
			</section>
		);
	}

	const unwrap = async () => {
		if (phase !== "idle") return;
		setError("");
		setPhase("opening");
		const started = Date.now();
		try {
			if (!match.revealed) await reveal();
			const wait = reducedMotion ? 0 : Math.max(0, UNWRAP_MS - (Date.now() - started));
			window.setTimeout(() => {
				setHidden(false);
				setPhase("shown");
			}, wait);
		} catch (caught) {
			setError(errorMessage(caught, "Could not open your gift. Please try again."));
			setPhase("idle");
		}
	};

	const showGift = !match.revealed || hidden || phase === "opening";
	if (showGift) {
		return (
			<section className="card santa-reveal" aria-labelledby="santa-reveal-heading">
				<p className="eyebrow">The names are out of the hat</p>
				<h2 id="santa-reveal-heading">{match.revealed ? "Your match is wrapped back up" : "You’re someone’s Secret Santa"}</h2>
				<p className="card-lead">Somewhere private? Tap the present to find out who you’re buying for.</p>
				<button
					type="button"
					className={`santa-gift${phase === "opening" ? " santa-gift-opening" : ""}`}
					onClick={unwrap}
					disabled={phase === "opening"}
					aria-label={phase === "opening" ? "Unwrapping…" : "Unwrap your Secret Santa match"}
				>
					<span className="santa-gift-lid" aria-hidden="true"><span className="santa-gift-bow" /></span>
					<span className="santa-gift-box" aria-hidden="true" />
					<span className="santa-gift-sparkles" aria-hidden="true">✨</span>
				</button>
				<p className="santa-gift-hint" aria-hidden="true">{phase === "opening" ? "Unwrapping…" : "Tap to unwrap"}</p>
				<p className="field-error" role="alert">{error}</p>
				<p className="visually-hidden" role="status" aria-live="polite">{phase === "opening" ? "Unwrapping your gift…" : ""}</p>
			</section>
		);
	}

	return (
		<section className={`card santa-reveal santa-match${phase === "shown" ? " santa-match-fresh" : ""}`} aria-labelledby="santa-reveal-heading">
			<p className="eyebrow">Shh… it’s a secret</p>
			<h2 id="santa-reveal-heading" ref={headingRef} tabIndex={-1} className="santa-match-heading">
				<span className="santa-match-lead">You’re Secret Santa for…</span>
				<span className="santa-match-name">
					<span className={`avatar santa-avatar santa-avatar-${avatarVariant(match.receiverId)} santa-avatar-lg`} aria-hidden="true">{initials(match.receiverName)}</span>
					{match.receiverName}!
				</span>
			</h2>
			<MatchDetails settings={state.settings} />
			<div className="santa-match-wishlist">
				<h3>{match.receiverName}’s wishlist</h3>
				{match.receiverWishlist
					? <p className="santa-wishlist-text">{match.receiverWishlist}</p>
					: <p className="santa-muted">No wishlist yet. They can add one any time and it’ll appear here, so check back closer to the day.</p>}
			</div>
			<div className="cluster">
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => { setHidden(true); setPhase("idle"); }}>
					<span aria-hidden="true">🎀</span> Hide again
				</button>
			</div>
		</section>
	);
}

function MatchDetails({ settings }: { settings: SantaSettingsDto }) {
	const { party } = usePartyContext();
	if (settings.spendLimitPence === null && !settings.exchangeDate && !settings.notes) return null;
	return (
		<>
			<ul className="santa-facts">
				{settings.spendLimitPence !== null && (
					<li><span aria-hidden="true">💷</span> Spend up to <strong>{formatMoney(settings.spendLimitPence, party.currency)}</strong></li>
				)}
				{settings.exchangeDate && (
					<li><span aria-hidden="true">📅</span> Swap gifts on <strong>{formatLongDate(settings.exchangeDate)}</strong></li>
				)}
			</ul>
			{settings.notes && <p className="santa-notes">{settings.notes}</p>}
		</>
	);
}
