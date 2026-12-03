import { useEffect } from "react";
import { Link } from "../components/Link";
import { countdownLabel, daysUntil, formatShortDate } from "../lib/format";
import { useDocumentTitle, useNow } from "../lib/hooks";
import { navigate } from "../lib/router";
import { IdentityMismatchBanner, LinkAccountBanner } from "./IdentityBanners";
import { useIdentityMismatch } from "./identity";
import { JoinPrompt } from "./JoinPrompt";
import { PartyProvider } from "./PartyProvider";
import { PartyTabsContext, usePartyContext } from "./party-context";
import { partyTabs } from "./tabs";
import "./party.css";

export interface PartyPageProps {
	partyId: string;
	/** Tab id from the URL; undefined means the overview. */
	tabId?: string;
}

export function PartyPage({ partyId, tabId }: PartyPageProps) {
	return (
		<PartyProvider partyId={partyId}>
			<PartyLayout tabId={tabId ?? "overview"} />
		</PartyProvider>
	);
}

function PartyLayout({ tabId }: { tabId: string }) {
	const { party, me, isAdmin, members, tabHref } = usePartyContext();
	const identityMismatch = useIdentityMismatch();
	const now = useNow();
	const activeTab = partyTabs.find((tab) => tab.id === tabId);
	useDocumentTitle(`${party.name} · Christmas Do`);

	useEffect(() => {
		if (!activeTab) navigate(tabHref("overview"), { replace: true });
	}, [activeTab, tabHref]);

	const days = party.eventDate ? daysUntil(party.eventDate, now) : undefined;
	const TabComponent = activeTab?.component;

	return (
		<div className="page party-page">
			<header className="party-header">
				<div className="party-header-text">
					<p className="eyebrow">
						{party.eventDate ? formatShortDate(party.eventDate) : "Date to be decided"}
						{days !== undefined && <span className="party-header-countdown"> · {countdownLabel(days)}</span>}
					</p>
					<h1>{party.name}</h1>
					<p className="party-header-meta">
						<span><span aria-hidden="true">👥 </span>{members.length} {members.length === 1 ? "person" : "people"}</span>
						{party.areaLabel && <span><span aria-hidden="true">📍 </span>{party.areaLabel}</span>}
						{isAdmin && <span className="pill pill-gold">Organiser</span>}
					</p>
				</div>
			</header>

			{me && <LinkAccountBanner />}
			{me && identityMismatch ? (
				<IdentityMismatchBanner />
			) : me ? (
				<>
					<nav className="tab-nav" aria-label="Party sections">
						<ul>
							{partyTabs.map((tab) => (
								<li key={tab.id}>
									<Link
										to={tabHref(tab.id)}
										scroll={false}
										className={tab.id === tabId ? "tab-link active" : "tab-link"}
										aria-current={tab.id === tabId ? "page" : undefined}
									>
										<span className="tab-icon" aria-hidden="true">{tab.icon}</span>
										{tab.label}
									</Link>
								</li>
							))}
						</ul>
					</nav>
					<section className="tab-panel" aria-label={activeTab?.label}>
						<PartyTabsContext.Provider value={partyTabs}>
							{TabComponent && <TabComponent />}
						</PartyTabsContext.Provider>
					</section>
				</>
			) : (
				<JoinPrompt />
			)}
		</div>
	);
}
