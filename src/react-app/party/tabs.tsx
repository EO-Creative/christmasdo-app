/**
 * The party TAB REGISTRY. Each party feature adds one import and one entry here.
 *
 * - `id` becomes the URL segment: /p/:partyId/<id> ("overview" is the default at /p/:partyId).
 * - `component` renders the tab body (no props; use usePartyContext()). It renders only after the
 *   visitor has joined, so `me` is set (use useCurrentMember()).
 * - `overviewCard` (optional) renders a compact "at a glance" summary on the Overview tab. The Overview
 *   wraps it in a card with the tab's icon, label and an "Open" link, so render only the body.
 *
 * Order here is the order of the tab navigation.
 */
import type { ComponentType } from "react";
import { GuestsOverviewCard } from "../guests/GuestsOverviewCard";
import { GuestsTab } from "../guests/GuestsTab";
import { Overview } from "./Overview";
import { BudgetOverviewCard } from "../budget/BudgetOverviewCard";
import { BudgetTab } from "../budget/BudgetTab";
import { ItineraryOverviewCard } from "../itinerary/ItineraryOverviewCard";
import { ItineraryTab } from "../itinerary/ItineraryTab";
import { SantaOverviewCard } from "../santa/SantaOverviewCard";
import { SantaTab } from "../santa/SantaTab";
import { DatesOverviewCard, DatesTab } from "../dates";
import { FunOverviewCard, FunTab } from "../fun/FunTab";
import { VenuesOverviewCard } from "../venues/VenuesOverviewCard";
import { VenuesTab } from "../venues/VenuesTab";
import { InviteOverviewCard, InviteTab } from "../invite";

export interface PartyTab {
	id: string;
	label: string;
	/** Emoji (or short text) shown beside the label. Decorative; hidden from screen readers. */
	icon: string;
	component: ComponentType;
	overviewCard?: ComponentType;
}

export const partyTabs: readonly PartyTab[] = [
	{ id: "overview", label: "Overview", icon: "🎄", component: Overview },
	{ id: "guests", label: "Guests", icon: "💌", component: GuestsTab, overviewCard: GuestsOverviewCard },
	{ id: "venues", label: "Venues", icon: "📍", component: VenuesTab, overviewCard: VenuesOverviewCard },
	{ id: "invite", label: "Invite", icon: "✉️", component: InviteTab, overviewCard: InviteOverviewCard },
	{ id: "budget", label: "Budget", icon: "💷", component: BudgetTab, overviewCard: BudgetOverviewCard },
	{ id: "plan", label: "Itinerary", icon: "🕰️", component: ItineraryTab, overviewCard: ItineraryOverviewCard },
	{ id: "santa", label: "Secret Santa", icon: "🎁", component: SantaTab, overviewCard: SantaOverviewCard },
	{ id: "dates", label: "Dates", icon: "📅", component: DatesTab, overviewCard: DatesOverviewCard },
	{ id: "fun", label: "Awards & fun", icon: "🏆", component: FunTab, overviewCard: FunOverviewCard },
];
