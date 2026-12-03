import { useState } from "react";
import { CopyLinkField } from "../components/CopyLinkField";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { countdownLabel, daysUntil, formatDateTime, formatMoney, initials } from "../lib/format";
import { useNow } from "../lib/hooks";
import { getAdminToken } from "../lib/storage";
import { DeletePartyCard, OtherDevicesCard, SecurePartyCard } from "./AccountCards";
import { organiserUrl, partyInviteUrl } from "./links";
import { PartyDetailsForm } from "./PartyDetailsForm";
import { usePartyContext, usePartyTabs } from "./party-context";
import type { PartyMember } from "./types";

/** The default party tab: details, countdown, invite, people and every feature's "at a glance" card. */
export function Overview() {
	const { party, partyId, isAdmin, organiserSecured, me, tabHref } = usePartyContext();
	const tabs = usePartyTabs();
	const now = useNow();
	const [editing, setEditing] = useState(false);
	const days = party.eventDate ? daysUntil(party.eventDate, now) : undefined;
	// Organiser links only exist for legacy parties nobody has secured with an account yet.
	const adminToken = isAdmin && !organiserSecured ? getAdminToken(partyId) : undefined;
	const cards = tabs.filter((tab) => tab.overviewCard);

	return (
		<div className="overview">
			<div className="overview-layout">
				<section className="card details-card" aria-labelledby="details-heading">
					<div className="card-header">
						<h2 id="details-heading">The plan</h2>
						{isAdmin && !editing && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(true)}>Edit details</button>}
					</div>
					{editing ? <PartyDetailsForm onDone={() => setEditing(false)} /> : (
						<>
							<div className="countdown" aria-live="polite">
								{days === undefined ? (
									<p className="countdown-value countdown-tbc">Date to be decided</p>
								) : (
									<>
										<p className="countdown-value">{countdownLabel(days)}</p>
										<p className="countdown-date">{formatDateTime(party.eventDate ?? "", party.startTime)}</p>
									</>
								)}
							</div>
							<dl className="detail-list">
								<div>
									<dt><span aria-hidden="true">🕖</span> Time</dt>
									<dd>{party.startTime ?? "To be decided"}</dd>
								</div>
								<div>
									<dt><span aria-hidden="true">📍</span> Area</dt>
									<dd>{party.areaLabel ?? "To be decided"}</dd>
								</div>
								<div>
									<dt><span aria-hidden="true">💷</span> Budget per head</dt>
									<dd>{party.budgetPerHeadPence !== null ? formatMoney(party.budgetPerHeadPence, party.currency) : "Not set"}</dd>
								</div>
							</dl>
							{party.notes && <p className="party-notes">{party.notes}</p>}
							{isAdmin && !party.eventDate && <p className="field-hint">Tip: add a date to start the countdown.</p>}
						</>
					)}
				</section>

				<div className="overview-side">
					<section className="card overview-invite" aria-labelledby="invite-heading">
						<h2 id="invite-heading">Invite your team</h2>
						<p className="card-lead">Anyone with this link can join, add venues and vote.</p>
						<CopyLinkField id="invite-link" label="Invite link" url={partyInviteUrl(partyId)}
							shareTitle={party.name} shareText={`Join “${party.name}” on Christmas Do`} />
					</section>

					<SecurePartyCard />

					{adminToken && (
						<section className="card organiser-card" aria-labelledby="organiser-heading">
							<h2 id="organiser-heading">Organiser link</h2>
							<p className="card-lead">Open this on another device to edit the party there. Keep it private: anyone with it can change details and remove people.</p>
							<details>
								<summary>Show organiser link</summary>
								<CopyLinkField id="organiser-link" label="Organiser link (private)" url={organiserUrl(partyId, adminToken, me?.id)} />
							</details>
						</section>
					)}

					<MembersCard />
					<OtherDevicesCard />
				</div>
			</div>

			{cards.length > 0 && (
				<section className="glance" aria-labelledby="glance-heading">
					<h2 id="glance-heading" className="section-title">At a glance</h2>
					<div className="glance-grid">
						{cards.map((tab) => {
							const Card = tab.overviewCard!;
							return (
								<article className="card glance-card" key={tab.id} aria-labelledby={`glance-${tab.id}`}>
									<header className="card-header">
										<h3 id={`glance-${tab.id}`}><span className="glance-icon" aria-hidden="true">{tab.icon}</span> {tab.label}</h3>
										<Link to={tabHref(tab.id)} className="btn btn-ghost btn-sm" aria-label={`Open ${tab.label}`}>Open <span aria-hidden="true">→</span></Link>
									</header>
									<Card />
								</article>
							);
						})}
					</div>
				</section>
			)}

			<DeletePartyCard />
		</div>
	);
}

function MembersCard() {
	const { members, me, isAdmin, partyId, api, refresh } = usePartyContext();
	const [busyId, setBusyId] = useState("");
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");

	const remove = async (member: PartyMember) => {
		const self = member.id === me?.id;
		const question = self
			? "Leave this party? You can rejoin with the invite link."
			: `Remove ${member.name} from the party?`;
		if (!window.confirm(question)) return;
		setBusyId(member.id);
		setStatus("");
		setError("");
		try {
			await api(`/api/parties/${partyId}/members/${member.id}`, { method: "DELETE" });
			await refresh();
			setStatus(self ? "You left the party." : `${member.name} was removed.`);
		} catch (caught) {
			setError(errorMessage(caught, "Could not update the guest list."));
		} finally {
			setBusyId("");
		}
	};

	return (
		<section className="card members-card" aria-labelledby="members-heading">
			<div className="card-header">
				<h2 id="members-heading">Who’s in</h2>
				<span className="pill">{members.length}</span>
			</div>
			<ul className="member-list">
				{members.map((member) => {
					const self = member.id === me?.id;
					return (
						<li key={member.id}>
							<span className="avatar" aria-hidden="true">{initials(member.name)}</span>
							<span className="member-name">{member.name}{self && <span className="pill pill-festive">You</span>}</span>
							{(isAdmin || self) && (
								<button type="button" className="btn btn-ghost btn-sm" disabled={busyId === member.id} onClick={() => remove(member)}
									aria-label={self ? "Leave the party" : `Remove ${member.name}`}>
									{self ? "Leave" : "Remove"}
								</button>
							)}
						</li>
					);
				})}
			</ul>
			<p className="field-hint" role="status" aria-live="polite">{status}</p>
			<div role="alert">{error && <p className="alert alert-error">{error}</p>}</div>
		</section>
	);
}
