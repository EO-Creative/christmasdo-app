import type { SantaSettingsDto, SantaStateDto } from "../../shared/secret-santa.ts";
import { usePartyContext } from "../party/party-context";

const timeFormat = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** "Names drawn 2 times · last Tue 1 Dec, 14:05": public, so a redraw can't happen quietly. */
export function DrawHistory({ settings }: { settings: SantaSettingsDto }) {
	if (settings.drawCount === 0 || settings.lastDrawnAt === null) return null;
	const times = settings.drawCount === 1 ? "once" : `${settings.drawCount} times`;
	return (
		<p className="santa-history">
			<span aria-hidden="true">🎩 </span>Names drawn {times} · last {timeFormat.format(new Date(settings.lastDrawnAt))}
			{settings.status === "open" && " (since reset)"}
		</p>
	);
}

/** Everyone can see the "keep apart" rules the organiser set. */
export function KeptApart({ state }: { state: SantaStateDto }) {
	const { members } = usePartyContext();
	if (state.exclusions.length === 0) return null;
	const nameOf = (memberId: string) => members.find((member) => member.id === memberId)?.name ?? "Someone";
	return (
		<div className="santa-kept-apart">
			<h3>Kept apart</h3>
			<p className="field-hint">The organiser set these, and everyone can see them.</p>
			<ul className="santa-pairs">
				{state.exclusions.map((pair) => (
					<li key={`${pair.memberA}-${pair.memberB}`}>
						<span>{nameOf(pair.memberA)} <span aria-hidden="true">⇎</span><span className="visually-hidden">and</span> {nameOf(pair.memberB)}</span>
					</li>
				))}
			</ul>
		</div>
	);
}
