import { useEffect, useMemo, useState } from "react";
import {
	buildChatMessage,
	buildEmailMessage,
	buildMailtoUrl,
	buildWhatsAppUrl,
	formatInviteLongDate,
	formatInviteTime,
	type InviteParty,
} from "../../shared/invite.ts";
import { CopyLinkField } from "../components/CopyLinkField";
import { readStorage, writeStorage } from "../lib/storage";
import { partyInviteUrl } from "../party/links";
import { usePartyContext } from "../party/party-context";
import { buildInviteSvg, downloadBlob, INVITE_IMAGE_HEIGHT, INVITE_IMAGE_WIDTH, inviteFilename, svgToPngBlob } from "./invite-image";
import { createQrMatrix } from "./qr";
import { QrCode } from "./QrCode";
import "./invite.css";

const noteOptInKey = (partyId: string) => `christmasdo-invite-note:${partyId}`;

/** Copies text and reports the outcome through a shared live status line. */
function useCopy(): [string, (text: string, what: string) => Promise<void>] {
	const [status, setStatus] = useState("");
	useEffect(() => {
		if (!status) return;
		const timer = window.setTimeout(() => setStatus(""), 3000);
		return () => window.clearTimeout(timer);
	}, [status]);
	const copy = async (text: string, what: string) => {
		try {
			await navigator.clipboard.writeText(text);
			setStatus(`${what} copied. Paste it wherever your team chats.`);
		} catch {
			setStatus("Could not copy automatically. Select the text and copy it.");
		}
	};
	return [status, copy];
}

/** The Invite tab: a printable invite card with QR code, share links and ready-made messages. */
export function InviteTab() {
	const { party, partyId, isAdmin } = usePartyContext();
	const url = partyInviteUrl(partyId);
	const host = window.location.host;
	const [includeNote, setIncludeNote] = useState(() => readStorage(noteOptInKey(partyId)) === "1");
	const [imageStatus, setImageStatus] = useState("");
	const [busy, setBusy] = useState(false);
	const [copyStatus, copy] = useCopy();

	// The organiser's notes appear on the invite only when they opt in (remembered on this device).
	const note = isAdmin && includeNote && party.notes ? party.notes : undefined;
	const inviteParty: InviteParty = useMemo(() => ({
		id: party.id, name: party.name, eventDate: party.eventDate, startTime: party.startTime, areaLabel: party.areaLabel,
	}), [party.id, party.name, party.eventDate, party.startTime, party.areaLabel]);
	const longDate = formatInviteLongDate(party.eventDate);
	const time = formatInviteTime(party.startTime);
	const chat = buildChatMessage({ party: inviteParty, url, note });
	const email = buildEmailMessage({ party: inviteParty, url, note });

	const toggleNote = (checked: boolean) => {
		setIncludeNote(checked);
		writeStorage(noteOptInKey(partyId), checked ? "1" : null);
	};

	const downloadImage = async () => {
		setBusy(true);
		setImageStatus("Wrapping up your invite…");
		try {
			const svg = buildInviteSvg({
				name: party.name,
				dateLine: longDate ?? "Date to be decided",
				timeLine: time ? `From ${time}` : undefined,
				areaLine: party.areaLabel ?? undefined,
				note,
				host,
				qr: createQrMatrix(url),
			});
			const blob = await svgToPngBlob(svg, INVITE_IMAGE_WIDTH, INVITE_IMAGE_HEIGHT);
			downloadBlob(blob, inviteFilename(party.name));
			setImageStatus("Invite image downloaded. Pop it in your team chat or an email.");
		} catch {
			setImageStatus("This browser could not create the image. Try Print instead and save as PDF.");
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="invite">
			<div className="invite-layout">
				<section className="invite-preview" aria-labelledby="invite-preview-heading">
					<div className="card-header">
						<h2 id="invite-preview-heading">Your invite</h2>
					</div>
					<p className="card-lead">Share it as an image, print it for the office noticeboard, or let people scan the code.</p>

					<article className="invite-card invite-printable" aria-label={`Invite to ${party.name}`}>
						<div className="invite-card-lights" aria-hidden="true">
							{Array.from({ length: 7 }, (_, index) => <span key={index} />)}
						</div>
						<p className="invite-card-eyebrow">You’re invited to</p>
						<h3 className="invite-card-name">{party.name}</h3>
						<p className="invite-card-divider" aria-hidden="true"><span>✦</span></p>
						<dl className="invite-card-details">
							<div>
								<dt>When</dt>
								<dd>{longDate ?? "Date to be decided"}</dd>
							</div>
							{time && (
								<div>
									<dt>Time</dt>
									<dd>From {time}</dd>
								</div>
							)}
							<div>
								<dt>Where</dt>
								<dd>{party.areaLabel ?? "Venue to be decided"}</dd>
							</div>
						</dl>
						{note && <p className="invite-card-note">“{note}”</p>}
						<div className="invite-card-join">
							<QrCode value={url} label={`QR code that opens the invite link ${url}`} className="invite-card-qr" />
							<p>
								<strong>Scan to join</strong>
								<span>or visit {host}</span>
							</p>
						</div>
					</article>

					{isAdmin && party.notes && (
						<label className="invite-note-toggle">
							<input type="checkbox" checked={includeNote} onChange={(event) => toggleNote(event.target.checked)} />
							<span>
								Add my party notes to the invite
								<span className="field-hint">Shown on this card, the image and the messages below. Never in link previews.</span>
							</span>
						</label>
					)}

					<div className="cluster invite-actions">
						<button type="button" className="btn btn-festive" onClick={downloadImage} disabled={busy}>
							<span aria-hidden="true">🖼️</span> {busy ? "Creating image…" : "Download image"}
						</button>
						<button type="button" className="btn btn-secondary" onClick={() => window.print()}>
							<span aria-hidden="true">🖨️</span> Print or save PDF
						</button>
					</div>
					<p className="invite-status" role="status" aria-live="polite">{imageStatus}</p>
				</section>

				<div className="invite-side">
					<section className="card" aria-labelledby="invite-link-heading">
						<h2 id="invite-link-heading">Send the link</h2>
						<p className="card-lead">Paste it into Slack, Teams, WhatsApp or email. It unfurls with the party name, date and area.</p>
						<CopyLinkField id="invite-tab-link" label="Invite link" url={url}
							shareTitle={`You're invited: ${party.name}`} shareText={`Join “${party.name}” on Christmas Do`} />
						<div className="cluster invite-share-links">
							<a className="btn btn-secondary btn-sm" href={buildWhatsAppUrl(chat)} target="_blank" rel="noopener noreferrer">
								<span aria-hidden="true">💬</span> WhatsApp
							</a>
							<a className="btn btn-secondary btn-sm" href={buildMailtoUrl(email)}>
								<span aria-hidden="true">✉️</span> Email
							</a>
						</div>
					</section>

					<section className="card" aria-labelledby="invite-messages-heading">
						<h2 id="invite-messages-heading">Ready-made messages</h2>
						<p className="card-lead">Copy, tweak if you like, and send.</p>

						<div className="invite-template">
							<div className="invite-template-header">
								<label className="field-label" htmlFor="invite-chat-message">Slack or Teams message</label>
								<button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(chat, "Message")}>Copy</button>
							</div>
							<textarea id="invite-chat-message" className="input invite-textarea" readOnly rows={8} value={chat}
								onFocus={(event) => event.currentTarget.select()} />
						</div>

						<div className="invite-template">
							<div className="invite-template-header">
								<label className="field-label" htmlFor="invite-email-subject">Email subject</label>
								<button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(email.subject, "Subject")}>Copy</button>
							</div>
							<input id="invite-email-subject" className="input" readOnly value={email.subject}
								onFocus={(event) => event.currentTarget.select()} />
						</div>

						<div className="invite-template">
							<div className="invite-template-header">
								<label className="field-label" htmlFor="invite-email-body">Email body</label>
								<button type="button" className="btn btn-ghost btn-sm" onClick={() => copy(email.body, "Email")}>Copy</button>
							</div>
							<textarea id="invite-email-body" className="input invite-textarea" readOnly rows={10} value={email.body}
								onFocus={(event) => event.currentTarget.select()} />
						</div>
						<a className="btn btn-primary btn-block" href={buildMailtoUrl(email)}>
							<span aria-hidden="true">✉️</span> Open in your email app
						</a>
						<p className="invite-status" role="status" aria-live="polite">{copyStatus}</p>
					</section>

					<InstallCard />
				</div>
			</div>
		</div>
	);
}

/** Chrome/Edge/Android fire this before offering installation. Not in the DOM typings yet. */
interface BeforeInstallPromptEvent extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/** "Add to home screen" tip, with a real Install button where the browser supports it. */
function InstallCard() {
	const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
	const [installed, setInstalled] = useState(() => window.matchMedia?.("(display-mode: standalone)").matches ?? false);

	useEffect(() => {
		const onPrompt = (event: Event) => {
			event.preventDefault();
			setInstallEvent(event as BeforeInstallPromptEvent);
		};
		const onInstalled = () => {
			setInstalled(true);
			setInstallEvent(null);
		};
		window.addEventListener("beforeinstallprompt", onPrompt);
		window.addEventListener("appinstalled", onInstalled);
		return () => {
			window.removeEventListener("beforeinstallprompt", onPrompt);
			window.removeEventListener("appinstalled", onInstalled);
		};
	}, []);

	if (installed) return null;

	const install = async () => {
		if (!installEvent) return;
		await installEvent.prompt();
		const choice = await installEvent.userChoice;
		if (choice.outcome === "accepted") setInstalled(true);
		setInstallEvent(null);
	};

	return (
		<section className="card invite-install" aria-labelledby="invite-install-heading">
			<h2 id="invite-install-heading"><span aria-hidden="true">📲</span> Keep it on your phone</h2>
			{installEvent ? (
				<>
					<p className="card-lead">Install Christmas Do for one-tap access to the countdown and the plan.</p>
					<button type="button" className="btn btn-secondary" onClick={install}>Install the app</button>
				</>
			) : (
				<p className="card-lead">
					Add Christmas Do to your home screen: on iPhone tap <strong>Share</strong> then <strong>Add to Home Screen</strong>;
					on Android use the browser menu’s <strong>Install app</strong>.
				</p>
			)}
		</section>
	);
}
