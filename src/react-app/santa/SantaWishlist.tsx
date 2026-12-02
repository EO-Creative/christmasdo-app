import { useId, useRef, useState, type FormEvent } from "react";
import { SANTA_WISHLIST_MAX, type SantaStateDto } from "../../shared/secret-santa.ts";
import { errorMessage } from "../lib/api";

const prompts = [
	{ label: "Sizes", text: "Sizes: " },
	{ label: "Hobbies", text: "Into: " },
	{ label: "Treats", text: "Favourite treats: " },
	{ label: "Hard no’s", text: "Please no: " },
];

interface SantaWishlistProps {
	state: SantaStateDto;
	save: (wishlist: string | null) => Promise<unknown>;
}

/** The participant's own wishlist. Only their Santa ever sees the text. */
export function SantaWishlist({ state, save }: SantaWishlistProps) {
	const id = useId();
	const saved = state.me.wishlist ?? "";
	const [draft, setDraft] = useState(saved);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const dirty = draft.trim() !== saved;
	const drawn = state.settings.status === "drawn";

	const addPrompt = (text: string) => {
		const separator = draft && !draft.endsWith("\n") ? "\n" : "";
		const next = `${draft}${separator}${text}`.slice(0, SANTA_WISHLIST_MAX);
		setDraft(next);
		setStatus("");
		requestAnimationFrame(() => {
			const textarea = textareaRef.current;
			if (!textarea) return;
			textarea.focus();
			textarea.setSelectionRange(next.length, next.length);
		});
	};

	const submit = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		setBusy(true);
		setError("");
		setStatus("");
		try {
			await save(draft.trim() || null);
			setDraft(draft.trim());
			setStatus(draft.trim()
				? drawn ? "Saved. Your Santa will see the update." : "Saved. Your Santa will see this once names are drawn."
				: "Wishlist cleared.");
		} catch (caught) {
			setError(errorMessage(caught, "Could not save your wishlist."));
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className="card santa-wishlist" aria-labelledby={`${id}-heading`}>
			<div className="card-header">
				<h2 id={`${id}-heading`}>Your wishlist</h2>
				{saved ? <span className="pill">Saved</span> : <span className="pill pill-gold">Not written yet</span>}
			</div>
			<p className="card-lead">Give your Santa a nudge: sizes, hobbies, a favourite chocolate, a hard no on novelty socks? Only the person buying for you will see it.</p>
			<form onSubmit={submit}>
				<div className="santa-prompts" role="group" aria-label="Wishlist ideas">
					{prompts.map((prompt) => (
						<button key={prompt.label} type="button" className="santa-prompt" onClick={() => addPrompt(prompt.text)}
							disabled={draft.length + prompt.text.length + 1 > SANTA_WISHLIST_MAX}>
							<span aria-hidden="true">+ </span>{prompt.label}
						</button>
					))}
				</div>
				<div className="field">
					<label htmlFor={`${id}-text`} className="visually-hidden">Your wishlist</label>
					<textarea
						id={`${id}-text`}
						ref={textareaRef}
						className="input santa-wishlist-input"
						value={draft}
						maxLength={SANTA_WISHLIST_MAX}
						rows={5}
						onChange={(event) => { setDraft(event.target.value); setStatus(""); }}
						placeholder={"Sizes: M top, size 6 shoes\nInto: bouldering, sourdough, true crime podcasts\nPlease no: candles, novelty socks"}
						aria-describedby={`${id}-count`}
					/>
					<p className="field-hint" id={`${id}-count`}>{draft.length}/{SANTA_WISHLIST_MAX}{drawn && " · You can keep editing after the draw."}</p>
				</div>
				<p className="field-error" role="alert">{error}</p>
				<div className="cluster">
					<button type="submit" className="btn btn-primary" disabled={busy || !dirty}>{busy ? "Saving…" : "Save wishlist"}</button>
					{dirty && !busy && <button type="button" className="btn btn-ghost" onClick={() => setDraft(saved)}>Undo changes</button>}
					<p className="santa-status" role="status" aria-live="polite">{status}</p>
				</div>
			</form>
		</section>
	);
}
