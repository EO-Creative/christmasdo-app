import { Hono, type Context } from "hono";
import { buildInviteMeta, renderInviteMetaTags } from "../../shared/invite.ts";
import { injectHeadTags } from "../lib/invite-html.ts";
import { loadParty } from "../lib/parties.ts";
import { isValidUuid } from "../lib/validation.ts";
import type { AppEnv } from "../types.ts";

/**
 * Mounted at /p. `wrangler.json` sends `/p/*` navigations to the Worker first
 * (`assets.run_worker_first`), so invite links pasted into Slack, Teams, WhatsApp or email unfurl
 * with the party's name, date and area. Everything else (unknown party, no database, errors) gets
 * the plain SPA index.html, which handles its own "not found" state.
 *
 * Privacy: only the party name, date and area are used. Never notes, members or admin data.
 */
export const invitePreviewRoutes = new Hono<AppEnv>();

async function fetchIndexHtml(c: Context<AppEnv>): Promise<Response> {
	const unavailable = () => {
		c.header("Cache-Control", "no-store");
		c.header("Retry-After", "5");
		return c.text("Christmas Do is briefly unavailable. Please refresh in a moment.", 503);
	};
	if (!c.env.ASSETS) return unavailable();
	try {
		// "/" rather than "/index.html": the assets layer redirects /index.html to / (html_handling).
		return await c.env.ASSETS.fetch(new Request(new URL("/", c.req.url), { headers: { Accept: "text/html" } }));
	} catch (error) {
		console.error(error);
		return unavailable();
	}
}

async function serveInvitePage(c: Context<AppEnv>): Promise<Response> {
	const index = await fetchIndexHtml(c);
	const partyId = c.req.param("partyId") ?? "";
	if (!index.ok || !c.env.DB || !isValidUuid(partyId)) return index;

	let party;
	try {
		party = await loadParty(c.env.DB, partyId.toLowerCase());
	} catch (error) {
		console.error(error);
		return index;
	}
	if (!party) return index;

	const origin = new URL(c.req.url).origin;
	const meta = buildInviteMeta({
		id: party.id,
		name: party.name,
		eventDate: party.event_date,
		startTime: party.start_time,
		areaLabel: party.area_label,
	}, origin);
	return injectHeadTags(index, renderInviteMetaTags(meta));
}

invitePreviewRoutes.get("/:partyId", serveInvitePage);
invitePreviewRoutes.get("/:partyId/*", serveInvitePage);
invitePreviewRoutes.get("*", fetchIndexHtml);
