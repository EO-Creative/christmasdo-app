/**
 * App shell: header, optional snowfall, routed page, footer.
 * Routes (see lib/router.ts): `/` landing · `/venues` and legacy `/?share=<id>` standalone venue
 * finder · `/p/:partyId[/:tab]` party pages · `/sign-in`, `/auth/verify`, `/account` (accounts) ·
 * anything else → not found. <AuthProvider> loads the signed-in account once for every page.
 */
import { useState } from "react";
import { AccountPage } from "./auth/AccountPage";
import { AuthProvider } from "./auth/AuthProvider";
import { BusinessAdminPage } from "./business/BusinessAdminPage";
import { BusinessPage } from "./business/BusinessPage";
import { ClaimVenuePage } from "./business/ClaimVenuePage";
import { NewVenuePage } from "./business/NewVenuePage";
import { VenueEditorPage } from "./business/VenueEditorPage";
import { SignInPage } from "./auth/SignInPage";
import { VerifyPage } from "./auth/VerifyPage";
import { Link } from "./components/Link";
import { SiteFooter } from "./components/SiteFooter";
import { SiteHeader } from "./components/SiteHeader";
import { Snowfall } from "./components/Snowfall";
import { useDocumentTitle, useMediaQuery } from "./lib/hooks";
import { useRoute, type Route } from "./lib/router";
import { readStorage, writeStorage } from "./lib/storage";
import { LandingPage } from "./landing/LandingPage";
import { PartyPage } from "./party/PartyPage";
import { VenueFinder } from "./venues/VenueFinder";
import "./components/site.css";

const snowKey = "christmasdo-snow";

function App() {
	const route = useRoute();
	const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
	const [snowPreference, setSnowPreference] = useState(() => readStorage(snowKey));
	// Snow is on by default, off by default for reduced-motion users; an explicit choice always wins.
	const snowOn = snowPreference === "on" || (snowPreference !== "off" && !reducedMotion);

	return (
		<AuthProvider>
			{snowOn && <Snowfall />}
			<div className="app-shell">
				<SiteHeader snowOn={snowOn} onToggleSnow={() => {
					const next = snowOn ? "off" : "on";
					writeStorage(snowKey, next);
					setSnowPreference(next);
				}} />
				<main id="main" tabIndex={-1}>
					<RouteView route={route} />
				</main>
				<SiteFooter />
			</div>
		</AuthProvider>
	);
}

function RouteView({ route }: { route: Route }) {
	switch (route.name) {
		case "landing":
			return <LandingPage />;
		case "venues":
			return <StandaloneVenues />;
		case "party":
			return <PartyPage key={route.partyId} partyId={route.partyId} tabId={route.tabId} />;
		case "sign-in":
			return <SignInPage />;
		case "verify":
			return <VerifyPage />;
		case "account":
			return <AccountPage />;
		case "business":
			return <BusinessPage />;
		case "business-claim":
			return <ClaimVenuePage />;
		case "business-new-venue":
			return <NewVenuePage />;
		case "business-venue":
			return <VenueEditorPage key={route.venueId} venueId={route.venueId} />;
		case "business-admin":
			return <BusinessAdminPage />;
		case "not-found":
			return <NotFound />;
	}
}

function StandaloneVenues() {
	useDocumentTitle("Find a Christmas party venue · Christmas Do");
	return <VenueFinder />;
}

function NotFound() {
	useDocumentTitle("Page not found · Christmas Do");
	return (
		<div className="page">
			<div className="card empty-state">
				<p className="empty-state-icon" aria-hidden="true">🦌</p>
				<h1>This page has wandered off</h1>
				<p>The link may be mistyped. Head back and start planning.</p>
				<Link to="/" className="btn btn-primary">Go to Christmas Do</Link>
			</div>
		</div>
	);
}

export default App;
