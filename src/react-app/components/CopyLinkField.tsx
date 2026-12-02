import { useState } from "react";

export interface CopyLinkFieldProps {
	/** Visible label for the read-only link field. */
	label: string;
	url: string;
	/** Title/text for the native share sheet; when set and supported, a Share button is shown. */
	shareTitle?: string;
	shareText?: string;
	id: string;
}

/** A read-only link with Copy and (where supported) native Share buttons, plus a live status. */
export function CopyLinkField({ label, url, shareTitle, shareText, id }: CopyLinkFieldProps) {
	const [status, setStatus] = useState("");
	const canShare = Boolean(shareTitle) && typeof navigator !== "undefined" && typeof navigator.share === "function";

	const copy = async () => {
		try {
			await navigator.clipboard.writeText(url);
			setStatus("Link copied");
		} catch {
			setStatus("Could not copy automatically. Select the link and copy it.");
		}
		window.setTimeout(() => setStatus(""), 2500);
	};

	const share = async () => {
		try {
			await navigator.share({ title: shareTitle, text: shareText, url });
		} catch {
			// Dismissed or unsupported: nothing to report.
		}
	};

	return (
		<div className="copy-link">
			<label className="field-label" htmlFor={id}>{label}</label>
			<div className="copy-link-row">
				<input id={id} className="input" readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
				<button type="button" className="btn btn-secondary" onClick={copy}>Copy</button>
				{canShare && <button type="button" className="btn btn-primary" onClick={share}>Share</button>}
			</div>
			<p className="copy-link-status" role="status" aria-live="polite">{status}</p>
		</div>
	);
}
