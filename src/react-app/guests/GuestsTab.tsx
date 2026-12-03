import { useId, useState } from "react";
import { DIETARY_TAGS, dietaryLabels, rsvpLabels, summariseGuests, type RsvpStatus } from "../../shared/guests.ts";
import { errorMessage } from "../lib/api";
import { initials } from "../lib/format";
import { getAdminToken } from "../lib/storage";
import { usePartyContext } from "../party/party-context";
import { GuestForm } from "./GuestForm";
import { guestsPath, rsvpIcons, useGuestList, type Guest, type GuestListResponse, type GuestUpdate } from "./guests-api";
import "./guests.css";

const rsvpChoices: { status: Exclude<RsvpStatus, "pending">; label: string }[] = [
	{ status: "yes", label: "Yes, I’m in!" },
	{ status: "maybe", label: "Maybe" },
	{ status: "no", label: "Can’t make it" },
];

const groups: { status: RsvpStatus; empty: string }[] = [
	{ status: "yes", empty: "No confirmed guests yet. Be the first!" },
	{ status: "maybe", empty: "Nobody on the fence." },
	{ status: "pending", empty: "Everyone has replied. Nice work!" },
	{ status: "no", empty: "No apologies so far." },
];

/** The list with my RSVP changed and the summary recomputed (for optimistic updates). */
function withMyRsvp(data: GuestListResponse, rsvp: RsvpStatus): GuestListResponse {
	const guests = data.guests.map((guest) => guest.isMe ? { ...guest, rsvp } : guest);
	return { ...data, guests, summary: summariseGuests(guests) };
}

/** Guests & RSVP tab: your RSVP, headcount, the guest list by status and organiser tools. */
export function GuestsTab() {
	const { state, reload, setData } = useGuestList();

	if (state.status === "loading") return <p className="loading-card" role="status">Checking the guest list twice…</p>;
	if (state.status === "error") {
		return (
			<div className="alert alert-error" role="alert">
				<span>{state.message}</span>
				<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>Try again</button>
			</div>
		);
	}
	const { data } = state;
	const me = data.guests.find((guest) => guest.isMe);
	return (
		<div className="guests-tab">
			{me && <RsvpCard me={me} reload={reload} setData={setData} />}
			<HeadcountCard data={data} />
			<OrganiserTools data={data} reload={reload} />
			<GuestGroups data={data} reload={reload} />
		</div>
	);
}

interface ListProps {
	reload: () => Promise<void>;
	setData: (update: (data: GuestListResponse) => GuestListResponse) => void;
}

function RsvpCard({ me, reload, setData }: { me: Guest } & ListProps) {
	const { api, partyId, party } = usePartyContext();
	const [saving, setSaving] = useState<RsvpStatus>();
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const [editingDetails, setEditingDetails] = useState(false);
	const headingId = useId();

	const choose = async (rsvp: RsvpStatus) => {
		if (rsvp === me.rsvp) return;
		const previous = me.rsvp;
		setError("");
		setSaving(rsvp);
		// Optimistic: move me to the new group (and update the counts) straight away.
		setData((data) => withMyRsvp(data, rsvp));
		try {
			await api(`${guestsPath(partyId)}/me`, { method: "PUT", json: { rsvp } });
			setStatus(rsvp === "yes" ? "Brilliant, you’re on the list! 🎄" : rsvp === "maybe" ? "Noted. Let us know when you can." : "Sorry you can’t make it. Thanks for letting us know.");
			await reload();
		} catch (caught) {
			setData((data) => withMyRsvp(data, previous));
			setError(errorMessage(caught, "Could not save your RSVP. Please try again."));
		} finally {
			setSaving(undefined);
		}
	};

	const saveDetails = async (update: GuestUpdate) => {
		await api(`${guestsPath(partyId)}/me`, { method: "PUT", json: update });
		await reload();
		setEditingDetails(false);
		setStatus("Your details are saved.");
	};

	const showDetails = me.rsvp === "yes" || me.rsvp === "maybe";
	const hasDetails = me.plusOnes > 0 || me.dietary.length > 0 || Boolean(me.dietaryNotes) || Boolean(me.accessibilityNotes)
		|| Boolean(me.organiserNoted?.length);

	return (
		<section className="card guests-rsvp" aria-labelledby={headingId}>
			<p className="eyebrow">Your RSVP</p>
			<h2 id={headingId}>{me.rsvp === "pending" ? `Can you make ${party.name}?` : `${rsvpIcons[me.rsvp]} Your answer: ${rsvpLabels[me.rsvp]}`}</h2>
			<div className="guests-rsvp-buttons" role="group" aria-label="Your RSVP">
				{rsvpChoices.map((choice) => (
					<button key={choice.status} type="button" aria-pressed={me.rsvp === choice.status} disabled={saving !== undefined}
						className={`guests-rsvp-btn guests-rsvp-btn-${choice.status}`} onClick={() => void choose(choice.status)}>
						<span className="guests-rsvp-emoji" aria-hidden="true">{rsvpIcons[choice.status]}</span>
						<span>{saving === choice.status ? "Saving…" : choice.label}</span>
					</button>
				))}
			</div>
			<p className="field-error" role="alert">{error}</p>
			<p className="guests-status" role="status" aria-live="polite">{status}</p>

			{showDetails && (editingDetails || !hasDetails ? (
				<div className="guests-rsvp-details">
					<h3 className="guests-subtitle">Help the organiser plan</h3>
					<GuestForm initial={me} submitLabel="Save my details" busyLabel="Saving…" onSubmit={saveDetails}
						onCancel={hasDetails ? () => setEditingDetails(false) : undefined} />
				</div>
			) : (
				<div className="guests-rsvp-summary">
					<GuestFacts guest={me} showNotes />
					<button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditingDetails(true)}>Edit my details</button>
				</div>
			))}
		</section>
	);
}

function HeadcountCard({ data }: { data: GuestListResponse }) {
	const { summary } = data;
	const tags = DIETARY_TAGS.filter((tag) => summary.dietary[tag]);
	return (
		<section className="card guests-headcount" aria-labelledby="guests-headcount-heading">
			<h2 id="guests-headcount-heading" className="visually-hidden">Headcount</h2>
			<div className="guests-tiles">
				<div className="guests-tile guests-tile-yes">
					<span className="stat-value">{summary.headcount}</span>
					<span className="stat-label">{rsvpLabels.yes}</span>
					{summary.plusOnes > 0 && <span className="guests-tile-note">incl. {summary.plusOnes} plus-{summary.plusOnes === 1 ? "one" : "ones"}</span>}
				</div>
				<div className="guests-tile">
					<span className="stat-value">{summary.counts.maybe}</span>
					<span className="stat-label">{rsvpLabels.maybe}</span>
				</div>
				<div className="guests-tile">
					<span className="stat-value">{summary.counts.pending}</span>
					<span className="stat-label">Waiting</span>
				</div>
				<div className="guests-tile">
					<span className="stat-value">{summary.counts.no}</span>
					<span className="stat-label">{rsvpLabels.no}</span>
				</div>
			</div>
			{tags.length > 0 && (
				<div className="guests-diet-tally">
					<h3 className="guests-subtitle">Dietary needs <span className="optional">(excluding people who can’t come)</span></h3>
					<ul className="guests-tag-list">
						{tags.map((tag) => <li key={tag} className="pill pill-gold">{dietaryLabels[tag]} × {summary.dietary[tag]}</li>)}
					</ul>
				</div>
			)}
		</section>
	);
}

/** Reads the `{ error }` text from a failed response, if any. */
async function responseError(response: Response, fallback: string): Promise<string> {
	try {
		const body: unknown = await response.json();
		if (body && typeof body === "object" && "error" in body && typeof body.error === "string" && body.error) return body.error;
	} catch {
		// Not JSON: use the fallback.
	}
	return fallback;
}

function OrganiserTools({ data, reload }: { data: GuestListResponse; reload: () => Promise<void> }) {
	const { isAdmin, api, partyId, refresh, browserId } = usePartyContext();
	const [status, setStatus] = useState("");
	const [downloading, setDownloading] = useState(false);
	if (!isAdmin) return null;

	const pending = data.guests.filter((guest) => guest.rsvp === "pending");
	const chaseText = pending.length ? `Still waiting to hear from: ${pending.map((guest) => guest.name).join(", ")}` : "";

	const addGuest = async (update: GuestUpdate) => {
		await api(guestsPath(partyId), { method: "POST", json: update });
		await Promise.all([reload(), refresh()]);
		setStatus(`${update.name} was added to the guest list.`);
	};

	const copyChase = async () => {
		try {
			await navigator.clipboard.writeText(chaseText);
			setStatus("Chase list copied. Paste it into your team chat.");
		} catch {
			setStatus("Could not copy automatically. Select the text and copy it.");
		}
	};

	const downloadCsv = async () => {
		setDownloading(true);
		setStatus("");
		try {
			const headers = new Headers({ "X-Browser-Id": browserId });
			const token = getAdminToken(partyId);
			if (token) headers.set("X-Party-Admin", token);
			const response = await fetch(`${guestsPath(partyId)}/export.csv`, { headers });
			if (!response.ok) throw new Error(await responseError(response, "Could not download the guest list."));
			const filename = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? "guest-list.csv";
			const url = URL.createObjectURL(await response.blob());
			const link = document.createElement("a");
			link.href = url;
			link.download = filename;
			document.body.append(link);
			link.click();
			link.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
			setStatus("Guest list downloaded.");
		} catch (caught) {
			setStatus(errorMessage(caught, "Could not download the guest list."));
		} finally {
			setDownloading(false);
		}
	};

	return (
		<section className="card guests-organiser" aria-labelledby="guests-organiser-heading">
			<div className="card-header">
				<h2 id="guests-organiser-heading">Organiser tools</h2>
				<span className="pill pill-gold">Only you</span>
			</div>
			<p className="guests-status" role="status" aria-live="polite">{status}</p>
			<div className="guests-organiser-grid">
				<details className="guests-panel">
					<summary>Add a guest</summary>
					<p className="card-lead">For people who won’t use the app. If they open the invite link later, they can pick their name from the list. Notes you write stay private to you.</p>
					<GuestForm includeName includeRsvp resetOnSuccess submitLabel="Add to the list" busyLabel="Adding…" onSubmit={addGuest} />
				</details>
				<div className="guests-panel">
					<h3 className="guests-subtitle">Chase list</h3>
					{pending.length ? (
						<>
							<label className="visually-hidden" htmlFor="guests-chase">Names still to reply</label>
							<textarea id="guests-chase" className="input guests-chase" readOnly value={chaseText} rows={3}
								onFocus={(event) => event.currentTarget.select()} />
							<button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyChase()}>Copy chase list</button>
						</>
					) : <p className="glance-muted">Everyone has replied. 🎉</p>}
				</div>
				<div className="guests-panel">
					<h3 className="guests-subtitle">Export</h3>
					<p className="glance-muted">Names, RSVPs, plus-ones, dietary needs and private notes, ready for the venue.</p>
					<button type="button" className="btn btn-secondary btn-sm" disabled={downloading} onClick={() => void downloadCsv()}>
						{downloading ? "Preparing…" : "Download CSV"}
					</button>
				</div>
			</div>
		</section>
	);
}

function GuestGroups({ data, reload }: { data: GuestListResponse; reload: () => Promise<void> }) {
	const { isAdmin, api, partyId, refresh } = usePartyContext();
	const [editingId, setEditingId] = useState("");
	const [status, setStatus] = useState("");

	const save = async (guest: Guest, update: GuestUpdate) => {
		await api(`${guestsPath(partyId)}/${guest.id}`, { method: "PUT", json: update });
		await Promise.all([reload(), update.name !== guest.name ? refresh() : Promise.resolve()]);
		setEditingId("");
		setStatus(`Saved ${update.name ?? guest.name}.`);
	};

	const reopenWarning = (guest: Guest) =>
		`Whoever claims ${guest.name} next will see their RSVP, Secret Santa match and budget as theirs. Notes ${guest.name} wrote themselves will be cleared.`;

	/** Detaches every device. The organiser then chooses whether the name can be picked again. */
	const unlink = async (guest: Guest) => {
		if (!window.confirm(`Unlink ${guest.name}’s device? Their RSVP and the rest of their entry stay.`)) return;
		const reopen = window.confirm(`Let someone else pick “${guest.name}” from the invite link?\n\n${reopenWarning(guest)}\n\nCancel keeps the name closed (you can re-open it later).`);
		try {
			await api(`${guestsPath(partyId)}/${guest.id}/unlink`, { method: "POST", json: { reopen } });
			await Promise.all([reload(), refresh()]);
			setEditingId("");
			setStatus(reopen ? `${guest.name}’s device was unlinked and the name can be picked again.` : `${guest.name}’s device was unlinked.`);
		} catch (caught) {
			setStatus(errorMessage(caught, "Could not unlink that device."));
		}
	};

	/** Re-opens a closed, device-less name (someone left it) so it appears in “I’m <name>” again. */
	const reopen = async (guest: Guest) => {
		if (!window.confirm(`Let someone pick “${guest.name}” from the invite link again?\n\n${reopenWarning(guest)}`)) return;
		try {
			await api(`${guestsPath(partyId)}/${guest.id}/unlink`, { method: "POST", json: { reopen: true } });
			await Promise.all([reload(), refresh()]);
			setEditingId("");
			setStatus(`${guest.name} can be picked from the invite link again.`);
		} catch (caught) {
			setStatus(errorMessage(caught, "Could not re-open that name."));
		}
	};

	return (
		<section className="guests-groups" aria-labelledby="guests-list-heading">
			<h2 id="guests-list-heading" className="section-title">Guest list <span className="pill">{data.summary.total}</span></h2>
			<p className="guests-status" role="status" aria-live="polite">{status}</p>
			<div className="guests-group-grid">
				{groups.map((group) => {
					const guests = data.guests.filter((guest) => guest.rsvp === group.status);
					return (
						<section key={group.status} className={`card guests-group guests-group-${group.status}`} aria-labelledby={`guests-group-${group.status}`}>
							<div className="card-header">
								<h3 id={`guests-group-${group.status}`}><span aria-hidden="true">{rsvpIcons[group.status]}</span> {rsvpLabels[group.status]}</h3>
								<span className="pill">{guests.length}</span>
							</div>
							{guests.length === 0 ? <p className="glance-muted">{group.empty}</p> : (
								<ul className="guests-list">
									{guests.map((guest) => (
										<li key={guest.id} className="guests-item">
											<div className="guests-item-row">
												<span className="avatar" aria-hidden="true">{initials(guest.name)}</span>
												<div className="guests-item-body">
													<span className="guests-item-name">
														{guest.name}
														{guest.isMe && <span className="pill pill-festive">You</span>}
														{isAdmin && !guest.onApp && <span className="pill" title="Added by the organiser. They can claim this name from the invite link.">Not on the app yet</span>}
													</span>
													<GuestFacts guest={guest} showNotes={data.canSeeNotes || guest.isMe} />
												</div>
												{isAdmin && editingId !== guest.id && (
													<button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditingId(guest.id)} aria-label={`Edit ${guest.name}`}>Edit</button>
												)}
											</div>
											{isAdmin && editingId === guest.id && (
												<div className="guests-item-edit">
													<GuestForm initial={guest} includeName includeRsvp submitLabel="Save" busyLabel="Saving…"
														onSubmit={(update) => save(guest, update)} onCancel={() => setEditingId("")} />
													{guest.onApp && !guest.isMe && (
														<div className="guests-unlink">
															<p className="field-hint">Wrong person picked this name? Unlinking their device keeps the RSVP; you then choose whether the name can be picked again.</p>
															<button type="button" className="btn btn-danger btn-sm" onClick={() => void unlink(guest)}>Unlink device</button>
														</div>
													)}
													{!guest.onApp && guest.claimable === false && (
														<div className="guests-unlink">
															<p className="field-hint">Nobody can pick this name from the invite link (someone used it before, then left).</p>
															<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reopen(guest)}>Let it be picked again</button>
														</div>
													)}
												</div>
											)}
										</li>
									))}
								</ul>
							)}
						</section>
					);
				})}
			</div>
		</section>
	);
}

/** Plus-ones, dietary tags and (when visible) private notes for one guest. */
function GuestFacts({ guest, showNotes }: { guest: Guest; showNotes: boolean }) {
	const notes = showNotes ? [guest.dietaryNotes, guest.accessibilityNotes].filter(Boolean) : [];
	const organiserNoted = Boolean(guest.organiserNoted?.length);
	if (guest.plusOnes === 0 && guest.dietary.length === 0 && notes.length === 0 && !organiserNoted) return null;
	return (
		<div className="guests-facts">
			{(guest.plusOnes > 0 || guest.dietary.length > 0) && (
				<ul className="guests-tag-list" aria-label={`${guest.name}: plus-ones and dietary needs`}>
					{guest.plusOnes > 0 && <li className="pill pill-primary">+{guest.plusOnes}</li>}
					{guest.dietary.map((tag) => <li key={tag} className="pill pill-gold">{dietaryLabels[tag]}</li>)}
				</ul>
			)}
			{showNotes && guest.dietaryNotes && <p className="guests-note"><span aria-hidden="true">🍽️</span> <span className="visually-hidden">Food notes: </span>{guest.dietaryNotes}</p>}
			{showNotes && guest.accessibilityNotes && <p className="guests-note"><span aria-hidden="true">♿</span> <span className="visually-hidden">Accessibility: </span>{guest.accessibilityNotes}</p>}
			{organiserNoted && <p className="guests-note"><span aria-hidden="true">📝</span> The organiser has noted some details for you.</p>}
		</div>
	);
}
