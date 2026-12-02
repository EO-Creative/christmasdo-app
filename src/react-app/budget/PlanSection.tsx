import { useId, useState, type FormEvent } from "react";
import { categoryEmoji, categoryLabels, EXPENSE_CATEGORIES, MAX_AMOUNT_PENCE, type ExpenseCategory } from "../../shared/budget.ts";
import { errorMessage } from "../lib/api";
import { currencySymbol, parseMoneyToPence, penceToInput } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import type { BudgetResponse, PlanLine } from "./types";

interface PlanSectionProps {
	data: BudgetResponse;
	money: (pence: number) => string;
	onChanged: () => Promise<void>;
}

/** Planned vs actual by category, plus the organiser's editable plan lines. */
export function PlanSection({ data, money, onChanged }: PlanSectionProps) {
	const { isAdmin, api, partyId } = usePartyContext();
	const [editing, setEditing] = useState<PlanLine | "new" | null>(null);
	const [busyId, setBusyId] = useState("");
	const [status, setStatus] = useState("");
	const [error, setError] = useState("");

	const planned = new Map<ExpenseCategory, number>();
	for (const line of data.plan) planned.set(line.category, (planned.get(line.category) ?? 0) + line.estimatedPence);
	const actual = new Map(data.totals.byCategory.map((entry) => [entry.category, entry.amountPence]));
	const rows = EXPENSE_CATEGORIES.filter((category) => planned.has(category) || actual.has(category));

	if (!isAdmin && data.plan.length === 0) return null;

	const remove = async (line: PlanLine) => {
		if (!window.confirm(`Remove “${line.label}” from the plan?`)) return;
		setBusyId(line.id);
		setStatus("");
		setError("");
		try {
			await api(`/api/parties/${partyId}/budget/plan/${line.id}`, { method: "DELETE" });
			await onChanged();
			setStatus(`Removed “${line.label}”.`);
		} catch (caught) {
			setError(errorMessage(caught, "Could not remove that line."));
		} finally {
			setBusyId("");
		}
	};

	return (
		<section className="card" aria-labelledby="budget-plan-heading">
			<div className="card-header">
				<h2 id="budget-plan-heading">Planned vs actual</h2>
				{isAdmin && editing === null && data.plan.length < data.limits.planLines && (
					<button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing("new")}>Add plan line</button>
				)}
			</div>
			{data.plan.length === 0 && (
				<p className="card-lead">Sketch out what you expect to spend (venue, food, a round of drinks) and see how reality compares.</p>
			)}

			{rows.length > 0 && data.plan.length > 0 && (
				<div className="budget-table-wrap">
					<table className="budget-table">
						<thead>
							<tr>
								<th scope="col">Category</th>
								<th scope="col">Planned</th>
								<th scope="col">Actual</th>
								<th scope="col">Diff.</th>
							</tr>
						</thead>
						<tbody>
							{rows.map((category) => {
								const plan = planned.get(category) ?? 0;
								const spent = actual.get(category) ?? 0;
								const difference = spent - plan;
								return (
									<tr key={category}>
										<th scope="row"><span aria-hidden="true">{categoryEmoji[category]}</span> {categoryLabels[category]}</th>
										<td>{planned.has(category) ? money(plan) : "—"}</td>
										<td>{money(spent)}</td>
										<td className={difference > 0 ? "budget-over" : "budget-under"}>
											{difference === 0 ? "On plan" : difference > 0 ? `${money(difference)} over` : `${money(-difference)} under`}
										</td>
									</tr>
								);
							})}
						</tbody>
						<tfoot>
							<tr>
								<th scope="row">Total</th>
								<td>{money(data.totals.plannedPence)}</td>
								<td>{money(data.totals.spentPence)}</td>
								<td className={data.totals.spentPence > data.totals.plannedPence ? "budget-over" : "budget-under"}>
									{data.totals.spentPence === data.totals.plannedPence ? "On plan"
										: data.totals.spentPence > data.totals.plannedPence ? `${money(data.totals.spentPence - data.totals.plannedPence)} over`
											: `${money(data.totals.plannedPence - data.totals.spentPence)} under`}
								</td>
							</tr>
						</tfoot>
					</table>
				</div>
			)}

			{data.plan.length > 0 && (
				<ul className="budget-plan-lines">
					{data.plan.map((line) => editing !== "new" && editing?.id === line.id ? (
						<li key={line.id}>
							<PlanLineForm line={line} currency={data.currency} onDone={async (message) => {
								setEditing(null);
								if (message) {
									await onChanged();
									setStatus(message);
								}
							}} />
						</li>
					) : (
						<li key={line.id} className="budget-plan-line">
							<span aria-hidden="true">{categoryEmoji[line.category]}</span>
							<span className="budget-plan-label">{line.label}</span>
							<span className="budget-plan-amount">{money(line.estimatedPence)}</span>
							{isAdmin && (
								<span className="budget-expense-actions">
									<button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(line)} disabled={busyId !== ""}
										aria-label={`Edit plan line ${line.label}`}>Edit</button>
									<button type="button" className="btn btn-ghost btn-sm" onClick={() => void remove(line)} disabled={busyId !== ""}
										aria-label={`Remove plan line ${line.label}`}>{busyId === line.id ? "Removing…" : "Remove"}</button>
								</span>
							)}
						</li>
					))}
				</ul>
			)}

			{editing === "new" && (
				<PlanLineForm currency={data.currency} onDone={async (message) => {
					setEditing(null);
					if (message) {
						await onChanged();
						setStatus(message);
					}
				}} />
			)}
			{!isAdmin && <p className="field-hint">Only the organiser can change the plan.</p>}
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			<p className="field-hint" role="status" aria-live="polite">{status}</p>
		</section>
	);
}

function PlanLineForm({ line, currency, onDone }: { line?: PlanLine; currency: string; onDone: (message?: string) => Promise<void> }) {
	const { api, partyId } = usePartyContext();
	const ids = useId();
	const [label, setLabel] = useState(line?.label ?? "");
	const [amountText, setAmountText] = useState(line ? penceToInput(line.estimatedPence) : "");
	const [category, setCategory] = useState<ExpenseCategory>(line?.category ?? "venue");
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);

	const submit = async (event: FormEvent) => {
		event.preventDefault();
		const estimatedPence = parseMoneyToPence(amountText);
		if (!label.trim()) return setError("Give the line a name, e.g. “Venue hire”.");
		if (estimatedPence === null || estimatedPence === undefined || estimatedPence > MAX_AMOUNT_PENCE) return setError("Enter an estimate like 250 or 12.50.");
		setSaving(true);
		setError("");
		try {
			await api(`/api/parties/${partyId}/budget/plan${line ? `/${line.id}` : ""}`, {
				method: line ? "PUT" : "POST",
				json: { label: label.trim(), estimatedPence, category },
			});
			await onDone(line ? `Updated “${label.trim()}”.` : `Added “${label.trim()}” to the plan.`);
		} catch (caught) {
			setError(errorMessage(caught, "Could not save the plan line."));
			setSaving(false);
		}
	};

	return (
		<form className="budget-plan-form" onSubmit={submit} noValidate>
			<div className="form-grid">
				<div className="field">
					<label htmlFor={`${ids}-label`}>Line</label>
					<input id={`${ids}-label`} value={label} maxLength={80} placeholder="Venue hire" onChange={(event) => setLabel(event.target.value)} />
				</div>
				<div className="field">
					<label htmlFor={`${ids}-amount`}>Estimate</label>
					<div className="input-affix">
						<span aria-hidden="true">{currencySymbol(currency)}</span>
						<input id={`${ids}-amount`} value={amountText} inputMode="decimal" placeholder="250" onChange={(event) => setAmountText(event.target.value)} />
					</div>
				</div>
				<div className="field">
					<label htmlFor={`${ids}-category`}>Category</label>
					<select id={`${ids}-category`} value={category} onChange={(event) => setCategory(event.target.value as ExpenseCategory)}>
						{EXPENSE_CATEGORIES.map((value) => <option key={value} value={value}>{categoryEmoji[value]} {categoryLabels[value]}</option>)}
					</select>
				</div>
			</div>
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			<div className="cluster">
				<button type="submit" className="btn btn-primary btn-sm" disabled={saving}>{saving ? "Saving…" : line ? "Save line" : "Add to plan"}</button>
				<button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => void onDone()}>Cancel</button>
			</div>
		</form>
	);
}
