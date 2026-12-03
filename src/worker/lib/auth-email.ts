/** The sign-in email (HTML + plain text). Inline styles only, no tables, readable in dark-mode clients. */
import { MAGIC_LINK_TTL_MS } from "./auth.ts";
import type { MailMessage } from "./mailer.ts";

export const SIGN_IN_SUBJECT = "Your Christmas Do sign-in link";

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}

/** Strips characters that could break the plain-text layout (party names are validated, but be safe). */
function plain(text: string): string {
	// eslint-disable-next-line no-control-regex
	return text.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
}

/**
 * `membership` is set only for a link requested from a validated membership (the requester's own place
 * in that party), so other requests can't put chosen text into the email.
 */
export function signInEmail({ to, link, membership }: {
	to: string; link: string; membership?: { partyName: string; memberName: string } | null;
}): MailMessage {
	const minutes = Math.round(MAGIC_LINK_TTL_MS / 60_000);
	const lead = membership
		? `Tap the button to sign in to Christmas Do and use “${plain(membership.partyName)}” as ${plain(membership.memberName)} on any of your devices.`
		: "Tap the button to sign in to Christmas Do.";
	const text = [
		"Hello from Christmas Do!",
		"",
		lead,
		"",
		`Sign in: ${link}`,
		"",
		`The link works once and expires in ${minutes} minutes.`,
		"If you didn't ask for this, you can ignore it — nobody can sign in without the link.",
		"",
		"— Christmas Do · https://christmasdo.app",
	].join("\n");

	const safeLink = escapeHtml(link);
	const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(SIGN_IN_SUBJECT)}</title>
<style>
@media (prefers-color-scheme: dark) {
	.cd-body { background:#0f1a15 !important; color:#eef3ef !important; }
	.cd-card { background:#18261f !important; border-color:#2c3f35 !important; }
	.cd-text { color:#eef3ef !important; }
	.cd-muted { color:#b9c7bf !important; }
	.cd-brand, .cd-link { color:#8fd3b0 !important; }
	.cd-brand span { color:#ff9a8f !important; }
	.cd-button { background:#8fd3b0 !important; color:#0f1a15 !important; }
}
</style>
</head>
<body class="cd-body" style="margin:0;padding:0;background:#fbf7f0;color:#1d2b24;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<div style="display:none;max-height:0;overflow:hidden;">Your sign-in link for Christmas Do (expires in ${minutes} minutes).</div>
<div style="max-width:480px;margin:0 auto;padding:32px 20px;">
	<p class="cd-brand" style="margin:0 0 20px;font-size:20px;font-weight:700;color:#1b4d38;">🎄 Christmas <span style="color:#b3261e;">Do</span></p>
	<div class="cd-card" style="background:#ffffff;border:1px solid #e6dccb;border-radius:16px;padding:28px 24px;">
		<h1 class="cd-text" style="margin:0 0 12px;font-size:22px;line-height:1.3;color:#1d2b24;">Your sign-in link</h1>
		<p class="cd-text" style="margin:0 0 24px;font-size:16px;line-height:1.5;color:#1d2b24;">${escapeHtml(lead)}</p>
		<p style="margin:0 0 24px;">
			<a class="cd-button" href="${safeLink}" style="display:inline-block;background:#1b4d38;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 24px;border-radius:999px;">Sign in to Christmas Do</a>
		</p>
		<p class="cd-muted" style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#4a5a52;">The link works once and expires in ${minutes} minutes.</p>
		<p class="cd-muted" style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#4a5a52;">If you didn't ask for this, you can ignore it — nobody can sign in without the link.</p>
		<p class="cd-muted" style="margin:0;font-size:12px;line-height:1.5;color:#4a5a52;word-break:break-all;">Button not working? Copy this into your browser:<br><a class="cd-link" href="${safeLink}" style="color:#1b4d38;">${safeLink}</a></p>
	</div>
	<p class="cd-muted" style="margin:20px 0 0;font-size:12px;color:#4a5a52;text-align:center;">Christmas Do · <a class="cd-link" href="https://christmasdo.app" style="color:#1b4d38;">christmasdo.app</a></p>
</div>
</body>
</html>`;
	return { to, subject: SIGN_IN_SUBJECT, html, text };
}
