import { useEffect, useState } from "react";
import type { PartyMember } from "../party/types";
import { ApiRequestError, errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import { guestsPath } from "./guests-api";
import "./guests.css";

/**
 * Shown in the JoinPrompt so this browser picks up an existing member ("I'm <name>") instead of
 * creating a duplicate:
 * - guests: the organiser-added names nobody has claimed (GET /guests/unclaimed → POST /:id/claim);
 * - the organiser (admin token on this device, not yet a member): everyone already in the party, so
 *   they can link this device to themselves (or anyone) via POST /members/:id/devices.
 * Renders nothing when there is nobody to pick.
 */
export function ClaimGuestPicker() {
	const { api, partyId, refresh, isAdmin, members } = usePartyContext();
	const [unclaimed, setUnclaimed] = useState<PartyMember[]>([]);
	const [selected, setSelected] = useState<PartyMember>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		if (isAdmin) return;
		let active = true;
		api<{ guests: PartyMember[] }>(`${guestsPath(partyId)}/unclaimed`)
			.then((data) => { if (active) setUnclaimed(data.guests); })
			.catch(() => { /* Optional helper: joining by name still works. */ });
		return () => {
			active = false;
		};
	}, [api, partyId, isAdmin]);

	const candidates = isAdmin ? members : unclaimed;
	if (candidates.length === 0) return null;

	const claim = async () => {
		if (!selected) return;
		setBusy(true);
		setError("");
		try {
			const path = isAdmin
				? `/api/parties/${encodeURIComponent(partyId)}/members/${encodeURIComponent(selected.id)}/devices`
				: `${guestsPath(partyId)}/${selected.id}/claim`;
			await api(path, { method: "POST" });
			await refresh();
		} catch (caught) {
			setError(errorMessage(caught, "Could not join as that guest. Please try again."));
			// Already claimed by someone else, or removed: take it off the list.
			if (!isAdmin && caught instanceof ApiRequestError && (caught.status === 404 || caught.status === 409)) {
				setUnclaimed((current) => current.filter((guest) => guest.id !== selected.id));
				setSelected(undefined);
			}
			setBusy(false);
		}
	};

	return (
		<div className="guests-claim" role="group" aria-labelledby="guests-claim-heading">
			<h3 id="guests-claim-heading" className="guests-subtitle">{isAdmin ? "Already in this party?" : "Already on the guest list?"}</h3>
			<p className="field-hint">
				{isAdmin
					? "You’re the organiser on this device. Tap your name to use this device as you, so you’re not added twice."
					: "The organiser added these people. Tap your name to pick up your invite."}
			</p>
			<div className="guests-claim-names">
				{candidates.map((guest) => (
					<button key={guest.id} type="button" aria-pressed={selected?.id === guest.id} disabled={busy}
						className={selected?.id === guest.id ? "guests-chip guests-chip-on" : "guests-chip"} onClick={() => setSelected(guest)}>
						I’m {guest.name}
					</button>
				))}
			</div>
			{selected && (
				<div className="cluster">
					<button type="button" className="btn btn-festive" disabled={busy} onClick={() => void claim()}>
						{busy ? "Joining…" : `Join as ${selected.name}`}
					</button>
					<button type="button" className="btn btn-ghost" disabled={busy} onClick={() => setSelected(undefined)}>Not me</button>
				</div>
			)}
			<p className="field-error" role="alert">{error}</p>
			<p className="guests-claim-or"><span>or join with a new name</span></p>
		</div>
	);
}
