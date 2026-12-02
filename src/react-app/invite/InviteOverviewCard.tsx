import { Link } from "../components/Link";
import { partyInviteUrl } from "../party/links";
import { usePartyContext } from "../party/party-context";
import { QrCode } from "./QrCode";
import "./invite.css";

/** "At a glance": a scannable QR thumbnail and a nudge to share the invite. */
export function InviteOverviewCard() {
	const { partyId, members, tabHref } = usePartyContext();
	const url = partyInviteUrl(partyId);
	const lonely = members.length <= 1;

	return (
		<div className="invite-glance">
			<QrCode value={url} label="QR code that opens the invite link" className="invite-glance-qr" />
			<div className="invite-glance-body">
				<p className="glance-muted">
					{lonely
						? "It’s quiet in here. Send the invite so the team can join."
						: "Get the stragglers in: share a card, a QR code or a ready-made message."}
				</p>
				<Link to={tabHref("invite")} className="btn btn-festive btn-sm">Share the invite</Link>
			</div>
		</div>
	);
}
