import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import {
	categoryEmoji, categoryLabels, EXPENSE_CATEGORIES, MAX_AMOUNT_PENCE, splitEqually, sumPence,
	type ExpenseCategory, type ExpenseSplitMode,
} from "../../shared/budget.ts";
import { errorMessage } from "../lib/api";
import { currencySymbol, formatMoney, parseMoneyToPence, penceToInput } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import type { Expense, ExpenseInput } from "./types";

interface ExpenseSheetProps {
	/** The expense being edited, or undefined to add a new one. */
	expense?: Expense;
	currency: string;
	/** Members whose RSVP is "no": not ticked by default when adding an equal split. */
	declinedMemberIds?: readonly string[];
	onClose: () => void;
	/** Called after a successful save with a short status message. */
	onSaved: (message: string) => void;
}

/** Parses an amount field into pence: null when blank, undefined when invalid or out of range. */
function parseAmount(text: string, allowZero = false): number | null | undefined {
	const pence = parseMoneyToPence(text);
	if (pence === null || pence === undefined) return pence;
	if (pence > MAX_AMOUNT_PENCE || (!allowZero && pence === 0)) return undefined;
	return pence;
}

/** Add / edit expense form in a modal sheet (bottom sheet on phones). Mount it only while open. */
export function ExpenseSheet({ expense, currency, declinedMemberIds = [], onClose, onSaved }: ExpenseSheetProps) {
	const { api, partyId, members, me } = usePartyContext();
	const dialogRef = useRef<HTMLDialogElement>(null);
	const ids = useId();
	const memberIds = useMemo(() => members.map((member) => member.id), [members]);
	const symbol = currencySymbol(currency);

	const [description, setDescription] = useState(expense?.description ?? "");
	const [amountText, setAmountText] = useState(expense ? penceToInput(expense.amountPence) : "");
	const [category, setCategory] = useState<ExpenseCategory>(expense?.category ?? "food");
	const [paidBy, setPaidBy] = useState(
		expense && memberIds.includes(expense.paidByMemberId) ? expense.paidByMemberId : me?.id ?? memberIds[0] ?? "",
	);
	const [splitMode, setSplitMode] = useState<ExpenseSplitMode>(expense?.splitMode ?? "equal");
	const [selected, setSelected] = useState<ReadonlySet<string>>(() => {
		if (expense) return new Set(expense.shares.map((share) => share.memberId).filter((id) => memberIds.includes(id)));
		// New expenses split between everyone who hasn't said no (pending, maybe and yes), or everyone if all said no.
		const declined = new Set(declinedMemberIds);
		const notDeclined = memberIds.filter((id) => !declined.has(id));
		return new Set(notDeclined.length > 0 ? notDeclined : memberIds);
	});
	const [exactTexts, setExactTexts] = useState<Record<string, string>>(() => Object.fromEntries(
		(expense?.splitMode === "exact" ? expense.shares : []).map((share) => [share.memberId, penceToInput(share.sharePence)]),
	));
	const [submitted, setSubmitted] = useState(false);
	const [saving, setSaving] = useState(false);
	const [serverError, setServerError] = useState("");

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog && !dialog.open) dialog.showModal();
		return () => dialog?.close();
	}, []);

	const amountPence = parseAmount(amountText);
	const amountError = amountPence === null ? "Enter how much it cost."
		: amountPence === undefined ? `Enter an amount like 12.50 (up to ${formatMoney(MAX_AMOUNT_PENCE, currency)}).` : "";
	const descriptionError = description.trim() ? "" : "Say what it was for.";

	const chosen = memberIds.filter((id) => selected.has(id));
	const equalPreview = typeof amountPence === "number" && chosen.length > 0 ? splitEqually(amountPence, chosen) : [];
	const exactValues = memberIds.map((id) => ({ memberId: id, pence: parseAmount(exactTexts[id] ?? "", true) }));
	const exactInvalid = exactValues.some((value) => value.pence === undefined);
	const exactTotal = sumPence(exactValues.map((value) => value.pence ?? 0));
	const exactRemaining = typeof amountPence === "number" ? amountPence - exactTotal : 0;

	let splitError = "";
	if (splitMode === "equal" && chosen.length === 0) splitError = "Choose at least one person to split with.";
	if (splitMode === "exact") {
		if (exactInvalid) splitError = "Each share must be an amount like 12.50.";
		else if (typeof amountPence === "number" && exactRemaining !== 0) {
			splitError = exactRemaining > 0
				? `${formatMoney(exactRemaining, currency)} still to assign.`
				: `That’s ${formatMoney(-exactRemaining, currency)} too much.`;
		}
	}
	const hasErrors = Boolean(amountError || descriptionError || splitError || !paidBy);

	const toggle = (id: string) => setSelected((current) => {
		const next = new Set(current);
		if (next.has(id)) next.delete(id); else next.add(id);
		return next;
	});

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setSubmitted(true);
		if (hasErrors || typeof amountPence !== "number") return;
		const base = { description: description.trim(), amountPence, category, paidByMemberId: paidBy };
		const body: ExpenseInput = splitMode === "equal"
			? { ...base, splitMode, memberIds: chosen }
			: { ...base, splitMode, shares: exactValues.filter((value) => (value.pence ?? 0) > 0).map((value) => ({ memberId: value.memberId, sharePence: value.pence ?? 0 })) };
		setSaving(true);
		setServerError("");
		try {
			await api(`/api/parties/${partyId}/budget/expenses${expense ? `/${expense.id}` : ""}`, { method: expense ? "PUT" : "POST", json: body });
			onSaved(expense ? `Updated “${base.description}”.` : `Added “${base.description}” — ${formatMoney(amountPence, currency)}.`);
		} catch (caught) {
			setServerError(errorMessage(caught, "Could not save the expense. Please try again."));
			setSaving(false);
		}
	};

	const headingId = `${ids}-heading`;
	return (
		<dialog ref={dialogRef} className="budget-sheet" aria-labelledby={headingId}
			onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}
			onClick={(event) => { if (event.target === event.currentTarget && !saving) onClose(); }}>
			<form className="budget-sheet-body" onSubmit={submit} noValidate>
				<header className="budget-sheet-header">
					<h2 id={headingId}>{expense ? "Edit expense" : "Add an expense"}</h2>
					<button type="button" className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving} aria-label="Close">✕</button>
				</header>

				<div className="field">
					<label htmlFor={`${ids}-description`}>What was it for?</label>
					<input id={`${ids}-description`} value={description} maxLength={100} autoComplete="off"
						placeholder="e.g. Venue deposit, mulled wine, taxis"
						aria-invalid={submitted && Boolean(descriptionError)} aria-describedby={`${ids}-description-error`}
						onChange={(event) => setDescription(event.target.value)} />
					<p id={`${ids}-description-error`} className="field-error">{submitted ? descriptionError : ""}</p>
				</div>

				<div className="budget-sheet-row">
					<div className="field">
						<label htmlFor={`${ids}-amount`}>Amount</label>
						<div className="input-affix">
							<span aria-hidden="true">{symbol}</span>
							<input id={`${ids}-amount`} value={amountText} inputMode="decimal" autoComplete="off" placeholder="12.50"
								aria-invalid={submitted && Boolean(amountError)} aria-describedby={`${ids}-amount-error`}
								onChange={(event) => setAmountText(event.target.value)} />
						</div>
						<p id={`${ids}-amount-error`} className="field-error">{submitted || (amountText && amountPence === undefined) ? amountError : ""}</p>
					</div>
					<div className="field">
						<label htmlFor={`${ids}-paid-by`}>Paid by</label>
						<select id={`${ids}-paid-by`} value={paidBy} onChange={(event) => setPaidBy(event.target.value)}>
							{members.map((member) => (
								<option key={member.id} value={member.id}>{member.id === me?.id ? `${member.name} (you)` : member.name}</option>
							))}
						</select>
					</div>
				</div>

				<fieldset className="budget-fieldset">
					<legend className="field-label">Category</legend>
					<div className="budget-chips">
						{EXPENSE_CATEGORIES.map((value) => (
							<label key={value} className="budget-chip">
								<input type="radio" name={`${ids}-category`} value={value} checked={category === value} onChange={() => setCategory(value)} />
								<span><span aria-hidden="true">{categoryEmoji[value]}</span> {categoryLabels[value]}</span>
							</label>
						))}
					</div>
				</fieldset>

				<fieldset className="budget-fieldset">
					<legend className="field-label">Split</legend>
					<div className="budget-segmented">
						<label className="budget-chip">
							<input type="radio" name={`${ids}-split`} checked={splitMode === "equal"} onChange={() => setSplitMode("equal")} />
							<span>Equally</span>
						</label>
						<label className="budget-chip">
							<input type="radio" name={`${ids}-split`} checked={splitMode === "exact"} onChange={() => setSplitMode("exact")} />
							<span>Exact amounts</span>
						</label>
					</div>

					{splitMode === "equal" ? (
						<>
							<div className="budget-split-tools">
								<span className="field-hint">{chosen.length} of {members.length} chosen
									{equalPreview.length > 0 && ` · about ${formatMoney(equalPreview[equalPreview.length - 1].sharePence, currency)} each`}</span>
								<span className="cluster">
									<button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set(memberIds))}>Select all</button>
									<button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(new Set())}>None</button>
								</span>
							</div>
							<ul className="budget-split-list">
								{members.map((member) => {
									const share = equalPreview.find((entry) => entry.memberId === member.id);
									return (
										<li key={member.id}>
											<label className="budget-split-person">
												<input type="checkbox" checked={selected.has(member.id)} onChange={() => toggle(member.id)} />
												<span>{member.name}{member.id === me?.id && " (you)"}</span>
											</label>
											<span className="budget-split-amount">{share ? formatMoney(share.sharePence, currency) : "—"}</span>
										</li>
									);
								})}
							</ul>
						</>
					) : (
						<>
							<ul className="budget-split-list">
								{members.map((member) => (
									<li key={member.id}>
										<label className="budget-split-person" htmlFor={`${ids}-exact-${member.id}`}>
											{member.name}{member.id === me?.id && " (you)"}
										</label>
										<div className="input-affix budget-exact-input">
											<span aria-hidden="true">{symbol}</span>
											<input id={`${ids}-exact-${member.id}`} className="input" inputMode="decimal" autoComplete="off" placeholder="0"
												value={exactTexts[member.id] ?? ""}
												onChange={(event) => setExactTexts((current) => ({ ...current, [member.id]: event.target.value }))} />
										</div>
									</li>
								))}
							</ul>
							<p className="field-hint" aria-live="polite">
								{formatMoney(exactTotal, currency)} of {typeof amountPence === "number" ? formatMoney(amountPence, currency) : "—"} assigned
							</p>
						</>
					)}
					<p className="field-error" role={submitted ? "alert" : undefined}>{submitted || splitMode === "exact" ? splitError : ""}</p>
				</fieldset>

				{serverError && <p className="alert alert-error" role="alert">{serverError}</p>}

				<footer className="budget-sheet-footer">
					<button type="button" className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
					<button type="submit" className="btn btn-festive" disabled={saving}>
						{saving ? "Saving…" : expense ? "Save changes" : "Add expense"}
					</button>
				</footer>
			</form>
		</dialog>
	);
}
