import { useEffect, useState } from "react";
import type { PartyMember } from "../party/types";
import { ApiRequestError, errorMessage } from "../lib/api";
import { usePartyContext } from "../party/party-context";
import { guestsPath } from "./guests-api";
import "./guests.css";

/**
 * Shown in the JoinPrompt: if the organiser added people by name, let this browser claim one of those
 * rows ("I'm on the list") instead of creating a duplicate member. Renders nothing when there are none.
 */
export function ClaimGuestPicker() {
	const { api, partyId, refresh } = usePartyContext();
	const [unclaimed, setUnclaimed] = useState<PartyMember[]>([]);
	const [selected, setSelected] = useState<PartyMember>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		let active = true;
		api<{ guests: PartyMember[] }>(`${guestsPath(partyId)}/unclaimed`)
			.then((data) => { if (active) setUnclaimed(data.guests); })
			.catch(() => { /* Optional helper: joining by name still works. */ });
		return () => {
			active = false;
		};
	}, [api, partyId]);

	if (unclaimed.length === 0) return null;

	const claim = async () => {
		if (!selected) return;
		setBusy(true);
		setError("");
		try {
			await api(`${guestsPath(partyId)}/${selected.id}/claim`, { method: "POST" });
			await refresh();
		} catch (caught) {
			setError(errorMessage(caught, "Could not join as that guest. Please try again."));
			// Already claimed by someone else, or removed: take it off the list.
			if (caught instanceof ApiRequestError && (caught.status === 404 || caught.status === 409)) {
				setUnclaimed((current) => current.filter((guest) => guest.id !== selected.id));
				setSelected(undefined);
			}
			setBusy(false);
		}
	};

	return (
		<div className="guests-claim" role="group" aria-labelledby="guests-claim-heading">
			<h3 id="guests-claim-heading" className="guests-subtitle">Already on the guest list?</h3>
			<p className="field-hint">The organiser added these people. Tap your name to pick up your invite.</p>
			<div className="guests-claim-names">
				{unclaimed.map((guest) => (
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
