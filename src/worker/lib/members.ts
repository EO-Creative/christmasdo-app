/**
 * "On the app": whether a party member can take part from a device of their own.
 *
 * Organiser-added guests start device-less (`party_members.browser_id IS NULL`) until someone claims
 * them. Features that need the person to act themselves (date poll replies, Secret Santa) use these
 * helpers, so the definition lives in exactly one place. The client never sees browser ids: features
 * filter server-side (date poll) or send ids/flags derived from these helpers (Santa `offAppMemberIds`,
 * Guests `onApp`).
 */
import type { PartyMemberRow } from "./parties.ts";

/**
 * SQL expression (0/1) that is true when the member row aliased `alias` is on the app.
 * `alias` must be a fixed identifier from code, never user input.
 */
export function onAppSql(alias = "party_members"): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error("Invalid SQL alias.");
	return `(${alias}.browser_id IS NOT NULL)`;
}

/** Row-level equivalent of `onAppSql` for a loaded member row. */
export function isOnApp(row: Pick<PartyMemberRow, "browser_id">): boolean {
	return row.browser_id !== null;
}
