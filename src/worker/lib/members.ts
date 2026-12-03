/**
 * "On the app": whether a party member can take part from a device of their own.
 *
 * Organiser-added guests start device-less (`party_members.browser_id IS NULL`) until someone claims
 * them. A member may also be linked to extra browsers through `member_devices` (0012, e.g. the
 * organiser's second device) or to an account (`user_id`, 0013), which works from any signed-in device. Features that need the person to act themselves (date poll replies,
 * Secret Santa) use these helpers, so the definition lives in exactly one place. The client never sees
 * browser ids: features filter server-side (date poll) or send ids/flags derived from these helpers
 * (Santa `offAppMemberIds`, Guests `onApp`, party `members[].onApp`).
 */
import type { PartyMemberRow } from "./parties.ts";

function checkAlias(alias: string): string {
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) throw new Error("Invalid SQL alias.");
	return alias;
}

/**
 * SQL expression (0/1): the member row aliased `alias` has an extra device in `member_devices`.
 * Select it as `has_device` when a loaded row will be passed to {@link isOnApp}.
 */
export function hasDeviceSql(alias = "party_members"): string {
	return `EXISTS (SELECT 1 FROM member_devices md WHERE md.member_id = ${checkAlias(alias)}.id)`;
}

/**
 * SQL expression (0/1) that is true when the member row aliased `alias` is on the app: its own
 * browser_id is set, it has a linked device or it belongs to an account. `alias` must be a fixed
 * identifier from code.
 */
export function onAppSql(alias = "party_members"): string {
	const table = checkAlias(alias);
	return `(${table}.browser_id IS NOT NULL OR ${table}.user_id IS NOT NULL OR ${hasDeviceSql(alias)})`;
}

/**
 * Row-level equivalent of `onAppSql` for a loaded member row. Rows loaded without `has_device` (see
 * {@link hasDeviceSql}) or `user_id` only count what they carry.
 */
export function isOnApp(row: Pick<PartyMemberRow, "browser_id" | "user_id"> & { has_device?: number | null }): boolean {
	return row.browser_id !== null || (row.user_id !== undefined && row.user_id !== null) || row.has_device === 1;
}
