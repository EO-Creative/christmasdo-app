import { useEffect, useState } from "react";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import { awardsPath, type AwardsState } from "./awards-api";
import "./fun.css";

const phaseLabels = { setup: "Picking awards", voting: "Voting open", revealed: "Winners revealed" } as const;

/** "At a glance": awards phase, my voting progress and the next thing to do. */
export function FunOverviewCard() {
	const { api, partyId, tabHref, isAdmin } = usePartyContext();
	const [state, setState] = useState<{ awards?: AwardsState; error?: string }>();

	useEffect(() => {
		let active = true;
		api<{ awards: AwardsState }>(awardsPath(partyId))
			.then((data) => { if (active) setState({ awards: data.awards }); })
			.catch((caught) => { if (active) setState({ error: errorMessage(caught, "Could not load the awards.") }); });
		return () => {
			active = false;
		};
	}, [api, partyId]);

	if (!state) return <p className="glance-muted" role="status">Polishing the trophies…</p>;
	if (!state.awards) return <p className="glance-muted">{state.error}</p>;

	const { phase, categories } = state.awards;
	const voted = categories.filter((category) => category.myVote).length;
	const crowned = categories.filter((category) => (category.result?.winners.length ?? 0) > 0).length;
	const href = tabHref("fun");

	return (
		<div className="fun-glance">
			<p><span className={phase === "voting" ? "pill pill-festive" : phase === "revealed" ? "pill pill-gold" : "pill"}>{phaseLabels[phase]}</span></p>
			{phase === "setup" && (
				<>
					<p className="glance-muted">
						{categories.length === 0
							? "No office awards yet. Suggest a few tongue-in-cheek categories for the team to vote on."
							: `${categories.length} ${categories.length === 1 ? "award" : "awards"} suggested so far.`}
					</p>
					<Link to={href} className="btn btn-primary btn-sm">{isAdmin && categories.length > 0 ? "Review & open voting" : "Suggest an award"}</Link>
				</>
			)}
			{phase === "voting" && (
				<>
					<p>You’ve voted in <strong>{voted} of {categories.length}</strong> {categories.length === 1 ? "category" : "categories"}.</p>
					<Link to={href} className={voted < categories.length ? "btn btn-festive btn-sm" : "btn btn-secondary btn-sm"}>
						{voted < categories.length ? "Cast your votes" : "Review your votes"}
					</Link>
				</>
			)}
			{phase === "revealed" && (
				<>
					<p className="glance-muted">
						{crowned === 0
							? "No votes came in, so there are no winners this time."
							: `${crowned} ${crowned === 1 ? "winner" : "winners"} crowned${crowned < categories.length
								? ` (${categories.length - crowned} ${categories.length - crowned === 1 ? "award" : "awards"} had no votes)` : ""}.`}
					</p>
					<Link to={href} className="btn btn-festive btn-sm">See the winners</Link>
				</>
			)}
		</div>
	);
}
