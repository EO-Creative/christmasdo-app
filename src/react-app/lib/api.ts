/** Fetch helpers. Every API error body has the shape `{ error: string }`. */

export class ApiRequestError extends Error {
	readonly status: number;

	constructor(message: string, status: number) {
		super(message);
		this.name = "ApiRequestError";
		this.status = status;
	}
}

export interface RequestJsonOptions {
	/** Message when the response is not JSON. */
	unreadableMessage?: string;
	/** Message when an error response has no `error` text. */
	failureMessage?: string;
}

/**
 * Fetches JSON and throws {@link ApiRequestError} with the server's `{ error }` text on failure.
 * Same-origin credentials (the HttpOnly session cookie) are always sent; a 401 means "sign in first"
 * and carries the server's friendly message.
 */
export async function requestJson<T>(url: string, init?: RequestInit, options: RequestJsonOptions = {}): Promise<T> {
	const response = await fetch(url, { credentials: "same-origin", ...init });
	let data: unknown;
	try {
		data = await response.json();
	} catch {
		throw new ApiRequestError(options.unreadableMessage ?? "The server returned an unreadable response. Please try again.", response.status);
	}
	if (!response.ok) {
		const message = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : "";
		const fallback = response.status === 401 ? "Please sign in first." : options.failureMessage ?? "Something went wrong. Please try again.";
		throw new ApiRequestError(message || fallback, response.status);
	}
	return data as T;
}

/** Human-readable message for a caught error. */
export function errorMessage(error: unknown, fallback: string): string {
	return error instanceof Error && error.message ? error.message : fallback;
}
