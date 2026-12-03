/**
 * Outgoing email, behind one tiny interface so swapping provider touches only this file.
 *
 * Transport: Cloudflare Email Service via the `send_email` binding `EMAIL` (wrangler.json). Local
 * development (`vite` / `wrangler dev`) simulates the binding and logs the message instead of sending.
 * Tests inject a fake `EMAIL` binding that captures messages (test-support/auth.mjs `fakeEmail()`).
 *
 * Failures are logged with the error code only: never the recipient or the message body (which may
 * carry a sign-in link).
 */
import type { WorkerBindings } from "../types.ts";

export const MAIL_FROM = { email: "hello@christmasdo.app", name: "Christmas Do" } as const;

export interface MailMessage {
	to: string;
	subject: string;
	html: string;
	text: string;
}

/**
 * `sent`: accepted by the provider. `rejected`: the provider refused this recipient (suppressed or an
 * address it considers invalid); callers treat it like success so responses never reveal anything
 * about an address.
 */
export type MailResult = "sent" | "rejected";

/** Thrown when mail can't be sent for reasons unrelated to the recipient (not configured, limits, outage). */
export class MailUnavailableError extends Error {
	readonly code: string;

	constructor(code: string) {
		super(`Email is unavailable (${code}).`);
		this.name = "MailUnavailableError";
		this.code = code;
	}
}

const recipientCodes = new Set(["E_RECIPIENT_SUPPRESSED", "E_VALIDATION_ERROR"]);

function errorCode(error: unknown): string {
	if (error && typeof error === "object" && "code" in error && typeof error.code === "string") return error.code.slice(0, 60);
	if (error instanceof TypeError) return "E_TYPE_ERROR";
	return "E_UNKNOWN";
}

export async function sendMail(env: Pick<WorkerBindings, "EMAIL">, message: MailMessage): Promise<MailResult> {
	if (!env.EMAIL) {
		console.error("mail: EMAIL binding is not configured");
		throw new MailUnavailableError("E_NOT_CONFIGURED");
	}
	try {
		await env.EMAIL.send({ from: { ...MAIL_FROM }, to: message.to, subject: message.subject, html: message.html, text: message.text });
		return "sent";
	} catch (error) {
		const code = errorCode(error);
		console.error(`mail: send failed (${code})`);
		if (recipientCodes.has(code)) return "rejected";
		throw new MailUnavailableError(code);
	}
}
