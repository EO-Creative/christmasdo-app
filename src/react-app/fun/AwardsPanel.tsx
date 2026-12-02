import { useId, useMemo, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import {
	AWARD_DESCRIPTION_MAX, AWARD_TITLE_MAX, DEFAULT_AWARD_EMOJI, STARTER_AWARDS, isValidAwardEmoji, joinNames,
	type AwardsPhase,
} from "../../shared/awards.ts";
import { errorMessage } from "../lib/api";
import { initials } from "../lib/format";
import { useCurrentMember, usePartyContext } from "../party/party-context";
import type { PartyMember } from "../party/types";
import { useAwards, type AwardCategory, type AwardsState } from "./awards-api";
import { AwardsNight } from "./AwardsNight";

const phaseSteps: { phase: AwardsPhase; label: string }[] = [
	{ phase: "setup", label: "Pick the awards" },
	{ phase: "voting", label: "Secret vote" },
	{ phase: "revealed", label: "Awards night" },
];

const phaseLeads: Record<AwardsPhase, string> = {
	setup: "Suggest some light-hearted awards for the team. Keep them kind: everyone should be happy to win one.",
	voting: "Votes are secret. Nobody (not even the organiser) sees who is winning until the big reveal.",
	revealed: "Voting has closed and the results are sealed for good. Start awards night to reveal them one by one on the big screen.",
};

/** Office awards: categories, secret voting and the reveal. */
export function AwardsPanel() {
	const { isAdmin, members } = usePartyContext();
	const me = useCurrentMember();
	const { awards, setAwards, loadError, reload, mutate, sendVote } = useAwards();
	const [status, setStatus] = useState<{ tone: "info" | "error"; text: string }>();
	const [busy, setBusy] = useState("");
	const [night, setNight] = useState(false);

	const run = async (key: string, action: () => Promise<unknown>, success?: string) => {
		setBusy(key);
		setStatus(undefined);
		try {
			await action();
			if (success) setStatus({ tone: "info", text: success });
		} catch (caught) {
			setStatus({ tone: "error", text: errorMessage(caught, "Something went wrong. Please try again.") });
			void reload();
		} finally {
			setBusy("");
		}
	};

	if (!awards) {
		return loadError ? (
			<div className="alert alert-error" role="alert">
				<span>{loadError}</span>
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>Try again</button>
			</div>
		) : <p className="loading-card" role="status">Polishing the trophies…</p>;
	}

	const { phase, categories } = awards;
	const setPhase = (next: AwardsPhase, success: string) =>
		run(`phase-${next}`, () => mutate("/phase", { method: "PUT", json: { phase: next } }), success);

	return (
		<div className="fun-awards stack">
			<section className="card" aria-labelledby="fun-awards-heading">
				<div className="card-header">
					<h2 id="fun-awards-heading"><span aria-hidden="true">🏆</span> Office awards</h2>
					<span className="pill pill-gold">{categories.length} {categories.length === 1 ? "award" : "awards"}</span>
				</div>
				<ol className="fun-steps" aria-label="Awards progress">
					{phaseSteps.map((step, index) => {
						const current = phaseSteps.findIndex((candidate) => candidate.phase === phase);
						const state = index < current ? "done" : index === current ? "current" : "todo";
						return (
							<li key={step.phase} className={`fun-step fun-step-${state}`} aria-current={state === "current" ? "step" : undefined}>
								<span className="fun-step-dot" aria-hidden="true">{state === "done" ? "✓" : index + 1}</span>
								<span>{step.label}</span>
							</li>
						);
					})}
				</ol>
				<p className="card-lead">{phaseLeads[phase]}</p>

				{phase === "revealed" && (
					<button type="button" className="btn btn-festive btn-lg btn-block fun-start-night" onClick={() => setNight(true)}
						disabled={categories.length === 0}>
						<span aria-hidden="true">✨</span> Start awards night
					</button>
				)}

				{isAdmin && (
					<div className="fun-admin">
						<p className="fun-admin-label"><span className="pill pill-gold">Organiser</span></p>
						<div className="cluster">
							{phase === "setup" && (
								<button type="button" className="btn btn-primary" disabled={categories.length === 0 || busy !== ""}
									onClick={() => setPhase("voting", "Voting is open! Share the link and let the nominations roll in.")}>
									Open voting
								</button>
							)}
							{phase === "voting" && (
								<>
									<button type="button" className="btn btn-festive" disabled={busy !== ""} onClick={() => {
										if (window.confirm("Close voting and reveal the winners to everyone? This is final: voting can’t be reopened afterwards.")) {
											void setPhase("revealed", "Winners revealed. Time for awards night!");
										}
									}}>Close voting &amp; reveal</button>
									<button type="button" className="btn btn-secondary" disabled={busy !== ""} onClick={() => {
										if (window.confirm("Go back to setup? This clears every vote cast so far, and everyone will need to vote again once voting reopens.")) {
											void setPhase("setup", "Back to setup. All votes were cleared.");
										}
									}}>Back to setup</button>
								</>
							)}
						</div>
						{phase === "voting" && <p className="field-hint">Revealing is final, so nobody can peek at the results and reopen voting.</p>}
						{phase === "setup" && categories.length === 0 && <p className="field-hint">Add at least one award to open voting.</p>}
					</div>
				)}
				<div role="status" aria-live="polite">
					{status && <p className={status.tone === "error" ? "alert alert-error" : "alert alert-success"}>{status.text}</p>}
				</div>
			</section>

			{phase === "setup" && <SetupView awards={awards} me={me} members={members} isAdmin={isAdmin} busy={busy} run={run} mutate={mutate} />}
			{phase === "voting" && <VotingView awards={awards} me={me} members={members} setAwards={setAwards} run={run} sendVote={sendVote} />}
			{phase === "revealed" && <ResultsView categories={categories} me={me} />}

			{night && <AwardsNight categories={categories} onClose={() => setNight(false)} />}
		</div>
	);
}

type Run = (key: string, action: () => Promise<unknown>, success?: string) => Promise<void>;
type Mutate = ReturnType<typeof useAwards>["mutate"];

interface SetupProps {
	awards: AwardsState;
	me: PartyMember;
	members: PartyMember[];
	isAdmin: boolean;
	busy: string;
	run: Run;
	mutate: Mutate;
}

function SetupView({ awards, me, members, isAdmin, busy, run, mutate }: SetupProps) {
	const { categories, maxCategories } = awards;
	const names = useMemo(() => new Map(members.map((member) => [member.id, member.name])), [members]);
	const full = categories.length >= maxCategories;
	const existing = new Set(categories.map((category) => category.title.toLowerCase()));
	const missingStarters = STARTER_AWARDS.filter((award) => !existing.has(award.title.toLowerCase())).length;

	const move = (index: number, offset: number) => {
		const ids = categories.map((category) => category.id);
		const [moved] = ids.splice(index, 1);
		ids.splice(index + offset, 0, moved);
		void run(`move-${moved}`, () => mutate("/order", { method: "PUT", json: { categoryIds: ids } }));
	};

	return (
		<>
			<section className="card" aria-labelledby="fun-categories-heading">
				<div className="card-header">
					<h2 id="fun-categories-heading">The shortlist of awards</h2>
					<span className="fun-count">{categories.length} / {maxCategories}</span>
				</div>
				{categories.length === 0 ? (
					<div className="empty-state">
						<span className="empty-state-icon" aria-hidden="true">🎖️</span>
						<p>No awards yet. {isAdmin ? "Add the starter pack for a quick win, or invent your own below." : "Suggest the first one below!"}</p>
					</div>
				) : (
					<ol className="fun-category-list">
						{categories.map((category, index) => {
							const canRemove = isAdmin || category.createdByMemberId === me.id;
							const by = category.createdByMemberId ? names.get(category.createdByMemberId) : undefined;
							return (
								<li key={category.id} className="fun-category">
									<span className="fun-category-emoji" aria-hidden="true">{category.emoji}</span>
									<div className="fun-category-text">
										<p className="fun-category-title">{category.title}</p>
										{category.description && <p className="fun-category-description">{category.description}</p>}
										{by && <p className="fun-category-meta">Suggested by {category.createdByMemberId === me.id ? "you" : by}</p>}
									</div>
									<div className="fun-category-actions">
										{isAdmin && (
											<>
												<button type="button" className="btn btn-ghost btn-sm" disabled={index === 0 || busy !== ""}
													aria-label={`Move “${category.title}” up`} onClick={() => move(index, -1)}>↑</button>
												<button type="button" className="btn btn-ghost btn-sm" disabled={index === categories.length - 1 || busy !== ""}
													aria-label={`Move “${category.title}” down`} onClick={() => move(index, 1)}>↓</button>
											</>
										)}
										{canRemove && (
											<button type="button" className="btn btn-ghost btn-sm" disabled={busy !== ""}
												aria-label={`Remove “${category.title}”`}
												onClick={() => void run(`delete-${category.id}`, () => mutate(`/categories/${category.id}`, { method: "DELETE" }), `Removed “${category.title}”.`)}>
												Remove
											</button>
										)}
									</div>
								</li>
							);
						})}
					</ol>
				)}
				{isAdmin && !full && missingStarters > 0 && (
					<div className="fun-starter">
						<p><strong>Short on ideas?</strong> Add {Math.min(missingStarters, maxCategories - categories.length)} ready-made awards like “{STARTER_AWARDS[0].title}” and “{STARTER_AWARDS[1].title}”. You can remove any you don’t fancy.</p>
						<button type="button" className="btn btn-secondary" disabled={busy !== ""}
							onClick={() => void run("starter", () => mutate("/starter-pack", { method: "POST" }), "Starter awards added. Remove any that don’t suit your team.")}>
							<span aria-hidden="true">🎁</span> Add the starter pack
						</button>
					</div>
				)}
			</section>

			{full ? (
				<p className="alert alert-info">That’s the maximum of {maxCategories} awards. Remove one to add another.</p>
			) : (
				<AddCategoryForm run={run} mutate={mutate} busy={busy} />
			)}
		</>
	);
}

function AddCategoryForm({ run, mutate, busy }: { run: Run; mutate: Mutate; busy: string }) {
	const id = useId();
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [emoji, setEmoji] = useState("");
	const [error, setError] = useState("");

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		const trimmed = title.trim();
		if (!trimmed) return setError("Give the award a title.");
		if (emoji.trim() && !isValidAwardEmoji(emoji.trim())) return setError("Use a single emoji (or leave it blank for a trophy).");
		setError("");
		let added = false;
		await run("add", async () => {
			await mutate("/categories", { method: "POST", json: { title: trimmed, description: description.trim() || null, emoji: emoji.trim() || null } });
			added = true;
		}, `Added “${trimmed}”.`);
		if (added) {
			setTitle("");
			setDescription("");
			setEmoji("");
		}
	};

	return (
		<form className="card fun-add" onSubmit={submit} aria-labelledby={`${id}-heading`} noValidate>
			<h2 id={`${id}-heading`}>Suggest an award</h2>
			<p className="card-lead">Funny is great, mean is not. Think “Best desk plant parent”, not “Most likely to be late”.</p>
			<div className="fun-add-grid">
				<div className="field fun-add-emoji">
					<label htmlFor={`${id}-emoji`}>Emoji</label>
					<input id={`${id}-emoji`} value={emoji} onChange={(event) => setEmoji(event.target.value)} placeholder={DEFAULT_AWARD_EMOJI}
						maxLength={16} autoComplete="off" />
				</div>
				<div className="field">
					<label htmlFor={`${id}-title`}>Award title</label>
					<input id={`${id}-title`} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={AWARD_TITLE_MAX}
						placeholder="e.g. Best Secret Santa gift" required aria-describedby={`${id}-error`} />
				</div>
			</div>
			<div className="field">
				<label htmlFor={`${id}-description`}>Description <span className="optional">(optional)</span></label>
				<input id={`${id}-description`} value={description} onChange={(event) => setDescription(event.target.value)}
					maxLength={AWARD_DESCRIPTION_MAX} placeholder="A line to read out on the night" />
				<p className="field-hint">{description.length} / {AWARD_DESCRIPTION_MAX}</p>
			</div>
			<p id={`${id}-error`} className="field-error" role="alert">{error}</p>
			<button type="submit" className="btn btn-primary" disabled={busy !== ""}>{busy === "add" ? "Adding…" : "Add award"}</button>
		</form>
	);
}

interface VotingProps {
	awards: AwardsState;
	me: PartyMember;
	members: PartyMember[];
	setAwards: Dispatch<SetStateAction<AwardsState | undefined>>;
	run: Run;
	sendVote: ReturnType<typeof useAwards>["sendVote"];
}

function VotingView({ awards, me, members, setAwards, run, sendVote }: VotingProps) {
	const { categories } = awards;
	const voted = categories.filter((category) => category.myVote).length;
	const nominees = members.filter((member) => member.id !== me.id);
	const percent = categories.length ? Math.round((voted / categories.length) * 100) : 0;

	/** Optimistic vote: update locally; the state is reloaded from the server once all votes settle. */
	const vote = (category: AwardCategory, nomineeId: string | null) => {
		setAwards((current) => current && {
			...current,
			categories: current.categories.map((item) => item.id !== category.id ? item : {
				...item,
				myVote: nomineeId,
				voterCount: Math.max(0, item.voterCount + (item.myVote ? 0 : 1) - (nomineeId ? 0 : 1)),
			}),
		});
		const path = `/categories/${category.id}/vote`;
		void run(`vote-${category.id}`, () => nomineeId
			? sendVote(path, { method: "PUT", json: { nomineeId } })
			: sendVote(path, { method: "DELETE" }));
	};

	if (nominees.length === 0) {
		return (
			<div className="empty-state card">
				<span className="empty-state-icon" aria-hidden="true">👥</span>
				<p>You’re the only one here so far. Invite the team from the Overview tab, then come back to vote.</p>
			</div>
		);
	}

	return (
		<section className="card" aria-labelledby="fun-vote-heading">
			<div className="card-header">
				<h2 id="fun-vote-heading">Cast your votes</h2>
				<span className={voted === categories.length ? "pill pill-festive" : "pill"}>{voted} of {categories.length} done</span>
			</div>
			<div className="fun-progress" role="progressbar" aria-label="Your votes" aria-valuemin={0} aria-valuemax={categories.length} aria-valuenow={voted}>
				<span style={{ width: `${percent}%` }} />
			</div>
			<p className="card-lead">{voted === categories.length ? "All done, thank you! You can change your mind until voting closes." : "You can’t vote for yourself, and nobody will see who you picked."}</p>
			<ul className="fun-vote-list">
				{categories.map((category) => (
					<li key={category.id} className={category.myVote ? "fun-vote fun-vote-done" : "fun-vote"}>
						<span className="fun-category-emoji" aria-hidden="true">{category.emoji}</span>
						<div className="fun-vote-body">
							<label className="fun-category-title" htmlFor={`fun-vote-${category.id}`}>{category.title}</label>
							{category.description && <p className="fun-category-description">{category.description}</p>}
							<div className="fun-vote-row">
								<select id={`fun-vote-${category.id}`} className="input fun-vote-select" value={category.myVote ?? ""}
									onChange={(event) => vote(category, event.target.value || null)}>
									<option value="">Choose someone…</option>
									{nominees.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
								</select>
								{category.myVote && (
									<button type="button" className="btn btn-ghost btn-sm" onClick={() => vote(category, null)}
										aria-label={`Clear your vote for “${category.title}”`}>Clear</button>
								)}
							</div>
							<p className="fun-category-meta">
								{category.myVote && <span className="fun-voted"><span aria-hidden="true">✓</span> Voted · </span>}
								{category.voterCount} {category.voterCount === 1 ? "person has" : "people have"} voted
							</p>
						</div>
					</li>
				))}
			</ul>
		</section>
	);
}

function ResultsView({ categories, me }: { categories: AwardCategory[]; me: PartyMember }) {
	const mine = categories.filter((category) => category.result?.winners.some((winner) => winner.memberId === me.id));
	return (
		<section className="card" aria-labelledby="fun-results-heading">
			<div className="card-header">
				<h2 id="fun-results-heading">The winners</h2>
			</div>
			{mine.length > 0 && (
				<p className="alert alert-success"><span><span aria-hidden="true">🎉</span> Congratulations! You won {joinNames(mine.map((category) => `“${category.title}”`))}.</span></p>
			)}
			<ol className="fun-results">
				{categories.map((category) => {
					const winners = category.result?.winners ?? [];
					return (
						<li key={category.id} className="fun-result">
							<span className="fun-category-emoji" aria-hidden="true">{category.emoji}</span>
							<div className="fun-category-text">
								<p className="fun-category-title">{category.title}</p>
								{winners.length === 0 ? <p className="fun-category-meta">No votes this time.</p> : (
									<ul className="fun-winners">
										{winners.map((winner) => (
											<li key={winner.memberId}>
												<span className="avatar" aria-hidden="true">{initials(winner.name)}</span>
												<span className="fun-winner-name">{winner.name}{winner.memberId === me.id && <span className="pill pill-festive">You</span>}</span>
											</li>
										))}
									</ul>
								)}
								{winners.length > 0 && (
									<p className="fun-category-meta">
										{winners.length > 1 && "Joint winners · "}
										{winners[0].votes} of {category.result?.totalVotes} {category.result?.totalVotes === 1 ? "vote" : "votes"}
									</p>
								)}
							</div>
						</li>
					);
				})}
			</ol>
		</section>
	);
}
