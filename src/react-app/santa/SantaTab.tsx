import { useId, useState } from "react";
import type { SantaStateDto } from "../../shared/secret-santa.ts";
import { errorMessage } from "../lib/api";
import { formatMoney, formatShortDate, initials } from "../lib/format";
import { DrawHistory, KeptApart } from "./SantaTransparency";
import { useCurrentMember, usePartyContext } from "../party/party-context";
import { SantaOrganiser } from "./SantaOrganiser";
import { SantaReveal } from "./SantaReveal";
import { SantaWishlist } from "./SantaWishlist";
import { avatarVariant, useSanta } from "./use-santa";
import "./santa.css";

/** Secret Santa tab: join, wishlist, the reveal, and (for the organiser) settings and the draw. */
export function SantaTab() {
	const { state, loadError, mutate, reload } = useSanta();

	if (!state) {
		return loadError ? (
			<div className="alert alert-error" role="alert">
				<span>{loadError}</span>
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>Try again</button>
			</div>
		) : <p className="loading-card" role="status">Checking Santa’s list…</p>;
	}
	return <SantaContent state={state} mutate={mutate} />;
}

function SantaContent({ state, mutate }: { state: SantaStateDto; mutate: ReturnType<typeof useSanta>["mutate"] }) {
	const { isAdmin } = usePartyContext();
	const drawn = state.settings.status === "drawn";
	const participating = state.me.participating;

	return (
		<div className="santa">
			<SantaHero state={state} />
			{drawn && participating && <SantaReveal state={state} reveal={() => mutate("/reveal", { method: "POST" })} />}
			{drawn && !participating && (
				<p className="alert alert-info">Names have been drawn and you’re not in this one. If you’d like to join, ask the organiser to reset the draw.</p>
			)}
			<div className="santa-layout">
				{/* Re-keyed on every draw/reset so a stale error from before (e.g. a failed add) doesn't linger. */}
				<SantaParticipants key={`${state.settings.status}-${state.settings.drawCount}`} state={state} mutate={mutate} />
				{participating && (
					<SantaWishlist state={state}
						save={(wishlist) => mutate("/wishlist", { method: "PUT", json: { wishlist } })} />
				)}
			</div>
			{isAdmin && <SantaOrganiser state={state} mutate={mutate} />}
		</div>
	);
}

function SantaHero({ state }: { state: SantaStateDto }) {
	const { party } = usePartyContext();
	const { settings, participants } = state;
	const drawn = settings.status === "drawn";
	return (
		<section className="santa-hero" aria-labelledby="santa-hero-heading">
			<div className="santa-hero-text">
				<p className="eyebrow">Secret Santa</p>
				<h2 id="santa-hero-heading">
					{drawn ? "Names are drawn. Happy shopping!" : participants.length === 0 ? "Who’s in for Secret Santa?" : "Joining is open"}
				</h2>
				<ul className="santa-hero-facts">
					<li className="pill">{participants.length} {participants.length === 1 ? "person" : "people"} in</li>
					<li className="pill pill-gold">
						{settings.spendLimitPence !== null ? `Spend up to ${formatMoney(settings.spendLimitPence, party.currency)}` : "No spend limit yet"}
					</li>
					{settings.exchangeDate && <li className="pill pill-festive">Swap on {formatShortDate(settings.exchangeDate)}</li>}
				</ul>
				{settings.notes && !drawn && <p className="santa-notes">{settings.notes}</p>}
				<DrawHistory settings={settings} />
			</div>
			<span className="santa-hero-art" aria-hidden="true">🎁</span>
		</section>
	);
}

function SantaParticipants({ state, mutate }: { state: SantaStateDto; mutate: ReturnType<typeof useSanta>["mutate"] }) {
	const { members, isAdmin } = usePartyContext();
	const me = useCurrentMember();
	const id = useId();
	const [busyId, setBusyId] = useState("");
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const drawn = state.settings.status === "drawn";
	const participantIds = new Set(state.participants.map((participant) => participant.memberId));
	// Organiser-added guests who haven't joined on their own device can't see a match, so they can't be added.
	const offApp = new Set(state.offAppMemberIds);
	const others = members.filter((member) => !participantIds.has(member.id) && member.id !== me.id && !offApp.has(member.id));
	const offAppCount = members.filter((member) => offApp.has(member.id) && !participantIds.has(member.id)).length;

	const act = async (memberId: string, action: "join" | "leave" | "add" | "remove", name: string) => {
		setBusyId(memberId);
		setError("");
		setStatus("");
		try {
			if (action === "join") await mutate("/participants", { method: "POST", json: {} });
			else if (action === "add") await mutate("/participants", { method: "POST", json: { memberId } });
			else await mutate(`/participants/${memberId}`, { method: "DELETE" });
			setStatus({
				join: "You’re in! Now jot down a wishlist for your Santa.",
				leave: "You’ve left Secret Santa.",
				add: `${name} is in.`,
				remove: `${name} was taken out of Secret Santa.`,
			}[action]);
		} catch (caught) {
			setError(errorMessage(caught, "Could not update Secret Santa."));
		} finally {
			setBusyId("");
		}
	};

	return (
		<section className="card santa-people" aria-labelledby={`${id}-heading`}>
			<div className="card-header">
				<h2 id={`${id}-heading`}>Who’s in</h2>
				<span className="pill">{state.participants.length}</span>
			</div>

			{!state.me.participating && !drawn && (
				<div className="santa-join">
					<p>Fancy it? Join and you’ll be secretly matched with someone to buy a gift for.</p>
					<button type="button" className="btn btn-festive" disabled={busyId === me.id} onClick={() => act(me.id, "join", me.name)}>
						<span aria-hidden="true">🎁</span> {busyId === me.id ? "Joining…" : "Count me in"}
					</button>
				</div>
			)}

			{state.participants.length === 0 ? (
				<p className="santa-muted">Nobody’s joined yet. Be the first!</p>
			) : (
				<ul className="santa-people-list">
					{state.participants.map((participant) => {
						const self = participant.memberId === me.id;
						return (
							<li key={participant.memberId}>
								<span className={`avatar santa-avatar santa-avatar-${avatarVariant(participant.memberId)}`} aria-hidden="true">{initials(participant.name)}</span>
								<span className="santa-person-name">
									{participant.name}
									{self && <span className="pill pill-festive">You</span>}
								</span>
								<span className={participant.hasWishlist ? "santa-wish-badge santa-wish-badge-done" : "santa-wish-badge"}>
									{participant.hasWishlist ? <><span aria-hidden="true">📝 </span>Wishlist</> : "No wishlist"}
								</span>
								{!drawn && (self || isAdmin) && (
									<button type="button" className="btn btn-ghost btn-sm" disabled={busyId === participant.memberId}
										onClick={() => act(participant.memberId, self ? "leave" : "remove", participant.name)}
										aria-label={self ? "Leave Secret Santa" : `Take ${participant.name} out of Secret Santa`}>
										{self ? "Leave" : "Remove"}
									</button>
								)}
							</li>
						);
					})}
				</ul>
			)}

			{isAdmin && !drawn && others.length > 0 && (
				<details className="santa-add">
					<summary>Add someone else ({others.length})</summary>
					<ul className="santa-people-list">
						{others.map((member) => (
							<li key={member.id}>
								<span className={`avatar santa-avatar santa-avatar-${avatarVariant(member.id)}`} aria-hidden="true">{initials(member.name)}</span>
								<span className="santa-person-name">{member.name}</span>
								<button type="button" className="btn btn-secondary btn-sm" disabled={busyId === member.id}
									onClick={() => act(member.id, "add", member.name)} aria-label={`Add ${member.name} to Secret Santa`}>Add</button>
							</li>
						))}
					</ul>
				</details>
			)}
			{isAdmin && !drawn && offAppCount > 0 && (
				<p className="field-hint">
					{offAppCount === 1 ? "1 guest isn’t" : `${offAppCount} guests aren’t`} on the app yet. They can join Secret Santa once they open the invite link and claim their name.
				</p>
			)}
			{drawn && <p className="field-hint">The draw is done, so the list is locked.</p>}
			{!isAdmin && <KeptApart state={state} />}
			<p className="field-error" role="alert">{error}</p>
			<p className="santa-status" role="status" aria-live="polite">{status}</p>
		</section>
	);
}
