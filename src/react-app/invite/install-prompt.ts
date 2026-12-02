/**
 * Captures the browser's install prompt as soon as the app loads. `beforeinstallprompt` fires once,
 * early, so it must be listened for at app level (imported from main.tsx), not only while the
 * Invite tab is mounted. Components read it with useInstallPrompt().
 */
import { useSyncExternalStore } from "react";

/** Chrome/Edge/Android fire this before offering installation. Not in the DOM typings yet. */
export interface BeforeInstallPromptEvent extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export interface InstallState {
	/** The deferred prompt, when the browser offers installation. */
	event: BeforeInstallPromptEvent | null;
	/** True once installed, or when already running as an installed app. */
	installed: boolean;
}

let state: InstallState = { event: null, installed: false };
const listeners = new Set<() => void>();

function setState(next: InstallState): void {
	state = next;
	for (const listener of listeners) listener();
}

if (typeof window !== "undefined") {
	try {
		if (window.matchMedia?.("(display-mode: standalone)").matches) state = { event: null, installed: true };
	} catch {
		// matchMedia unavailable: assume not installed.
	}
	window.addEventListener("beforeinstallprompt", (event) => {
		event.preventDefault();
		setState({ event: event as BeforeInstallPromptEvent, installed: false });
	});
	window.addEventListener("appinstalled", () => setState({ event: null, installed: true }));
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Live install state. */
export function useInstallPrompt(): InstallState {
	return useSyncExternalStore(subscribe, () => state, () => state);
}

/** Shows the browser's install dialog. The prompt can be used once, so it is cleared afterwards. */
export async function promptInstall(): Promise<void> {
	const event = state.event;
	if (!event) return;
	await event.prompt();
	const choice = await event.userChoice;
	setState({ event: null, installed: choice.outcome === "accepted" });
}
