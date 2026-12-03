/** Hooks behind the party identity banners (IdentityBanners.tsx). */
import { useCallback, useState } from "react";
import { useAuth } from "../auth/auth-context";
import { readSessionFlag, writeSessionFlag } from "../lib/storage";
import { usePartyContext } from "./party-context";

export function maskEmail(email: string): string {
	const at = email.lastIndexOf("@");
	return `${email.slice(0, 1)}•••${email.slice(at)}`;
}

/** A per-tab flag in sessionStorage. */
export function useAcknowledged(key: string): [boolean, () => void] {
	const [, setVersion] = useState(0);
	const acknowledged = readSessionFlag(key);
	const acknowledge = useCallback(() => {
		writeSessionFlag(key);
		setVersion((version) => version + 1);
	}, [key]);
	return [acknowledged, acknowledge];
}

export function useIdentityAckKey(): string {
	const { partyId, me, browserMember } = usePartyContext();
	return `identity-ack:${partyId}:${me?.id ?? ""}:${browserMember?.id ?? ""}`;
}

/** True while the signed-in account's place differs from this browser's and the person hasn't chosen yet. */
export function useIdentityMismatch(): boolean {
	const { me, browserMember } = usePartyContext();
	const { user } = useAuth();
	const [acknowledged] = useAcknowledged(useIdentityAckKey());
	return Boolean(user && me && browserMember && browserMember.id !== me.id && !acknowledged);
}
