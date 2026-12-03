import { SANTA_MIN_PARTICIPANTS } from "../../shared/secret-santa.ts";
import { Link } from "../components/Link";
import { formatMoney } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import { useSanta } from "./use-santa";
import "./santa.css";

/** "At a glance": draw status, head count, spend limit and the caller's next step. Never shows a match. */
export function SantaOverviewCard() {
	const { party, tabHref, isAdmin } = usePartyContext();
	const { state, loadError } = useSanta();
	const href = tabHref("santa");

	if (!state) return <p className="glance-muted" role="status">{loadError || "Checking Santa’s list…"}</p>;

	const { settings, participants, me, myMatch, progress } = state;
	const drawn = settings.status === "drawn";

	let next: { text: string; action?: string; festive?: boolean };
	if (drawn && myMatch && !myMatch.revealed) next = { text: "You’re someone’s Santa!", action: "Tap to reveal", festive: true };
	else if (drawn && myMatch?.revealed) next = { text: "You’ve opened your match. Mum’s the word 🤫" };
	else if (drawn) next = { text: me.participating ? "Your match left the party. The organiser can redraw." : "Names are drawn. You’re sitting this one out." };
	else if (!me.participating) next = { text: "Fancy a gift swap? Join in.", action: "Count me in", festive: true };
	else if (!me.wishlist) next = { text: "You’re in. Help your Santa out:", action: "Write a wishlist" };
	else if (isAdmin && participants.length >= SANTA_MIN_PARTICIPANTS) next = { text: "Everyone ready?", action: "Draw names" };
	else next = { text: "You’re in, wishlist written. Waiting for the draw." };

	return (
		<div className="santa-glance">
			<div className="stat-row">
				<div className="stat">
					<span className="stat-value">{participants.length}</span>
					<span className="stat-label">{drawn ? "drawn" : "in so far"}</span>
				</div>
				<div className="stat">
					<span className="stat-value">{settings.spendLimitPence !== null ? formatMoney(settings.spendLimitPence, party.currency) : "–"}</span>
					<span className="stat-label">spend limit</span>
				</div>
				{isAdmin && progress && (
					<div className="stat">
						<span className="stat-value">{progress.revealedCount}/{progress.total}</span>
						<span className="stat-label">opened</span>
					</div>
				)}
			</div>
			<p className="glance-muted">
				<span className={drawn ? "pill pill-festive" : "pill"}>{drawn ? "Drawn" : "Joining open"}</span> {next.text}
			</p>
			{next.action && (
				<Link to={href} className={next.festive ? "btn btn-festive btn-sm" : "btn btn-secondary btn-sm"}>
					{next.festive && <span aria-hidden="true">🎁</span>} {next.action}
				</Link>
			)}
		</div>
	);
}
