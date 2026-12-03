import { useState, type ReactNode } from "react";
import { budgetUsage, categoryEmoji, categoryLabels, perHeadBasisText, perHeadLabel, type Transfer } from "../../shared/budget.ts";
import { errorMessage } from "../lib/api";
import { formatMoney, formatShortDate, toIsoDate } from "../lib/format";
import { useCurrentMember, usePartyContext } from "../party/party-context";
import { ExpenseSheet } from "./ExpenseSheet";
import { PlanSection } from "./PlanSection";
import type { BudgetResponse, Expense, Payment } from "./types";
import { memberNamer, useBudget } from "./use-budget";
import "./budget.css";

type SheetState = { mode: "closed" } | { mode: "add" } | { mode: "edit"; expense: Expense };

/** Party tab: shared expenses, balances, settle-up and the organiser's plan. */
export function BudgetTab() {
	const { party, members, isAdmin, api, partyId } = usePartyContext();
	const me = useCurrentMember();
	const { data, error, loading, reload } = useBudget();
	const [sheet, setSheet] = useState<SheetState>({ mode: "closed" });
	const [status, setStatus] = useState("");
	const [actionError, setActionError] = useState("");
	const [busy, setBusy] = useState("");
	const currency = data?.currency ?? party.currency;
	const money = (pence: number) => formatMoney(pence, currency);
	const nameOf = memberNamer(members, me.id);

	/** Runs a mutation with a per-item pending state, then reloads. */
	const act = async <T,>(key: string, run: () => Promise<T>, success: string | ((result: T) => string), failure: string) => {
		setBusy(key);
		setActionError("");
		setStatus("");
		try {
			const result = await run();
			await reload();
			setStatus(typeof success === "function" ? success(result) : success);
		} catch (caught) {
			setActionError(errorMessage(caught, failure));
		} finally {
			setBusy("");
		}
	};

	const markPaid = (transfer: Transfer, budget: BudgetResponse) => act(
		`transfer:${transfer.fromMemberId}:${transfer.toMemberId}`,
		async () => api<{ alreadyRecorded: boolean }>(`/api/parties/${partyId}/budget/payments`, {
			method: "POST",
			json: { ...transfer, requestId: await transferRequestId(transfer, budget) },
		}),
		(result) => result.alreadyRecorded
			? "Someone already marked that one as paid. All up to date."
			: `Recorded: ${nameOf(transfer.fromMemberId)} paid ${nameOf(transfer.toMemberId, "you")} ${money(transfer.amountPence)}. 🎉`,
		"Could not record that payment.",
	);

	const removeExpense = (expense: Expense) => {
		if (!window.confirm(`Delete “${expense.description}” (${money(expense.amountPence)})?`)) return;
		void act(`expense:${expense.id}`, () => api(`/api/parties/${partyId}/budget/expenses/${expense.id}`, { method: "DELETE" }),
			`Deleted “${expense.description}”.`, "Could not delete that expense.");
	};

	const undoPayment = (payment: Payment) => {
		if (!window.confirm(`Undo ${nameOf(payment.fromMemberId)} → ${nameOf(payment.toMemberId)} ${money(payment.amountPence)}?`)) return;
		void act(`payment:${payment.id}`, () => api(`/api/parties/${partyId}/budget/payments/${payment.id}`, { method: "DELETE" }),
			"Payment removed.", "Could not remove that payment.");
	};

	if (!data) {
		return (
			<div className="budget-tab">
				{error ? (
					<div className="alert alert-error" role="alert">
						<span>{error}</span>
						<button type="button" className="btn btn-secondary btn-sm" onClick={() => void reload()}>Try again</button>
					</div>
				) : <p className="loading-card" role="status">Counting the kitty…</p>}
			</div>
		);
	}

	const atCap = data.expenses.length >= data.limits.expenses;
	const addButton = (
		<button type="button" className="btn btn-festive" onClick={() => setSheet({ mode: "add" })} disabled={atCap}>
			<span aria-hidden="true">＋</span> Add expense
		</button>
	);

	return (
		<div className="budget-tab">
			<MyBalanceHero data={data} meId={me.id} money={money} nameOf={nameOf} action={addButton} />

			<p className="visually-hidden" role="status" aria-live="polite">{loading ? "Updating…" : status}</p>
			{status && <p className="alert alert-success budget-flash">{status}</p>}
			{actionError && <p className="alert alert-error" role="alert">{actionError}</p>}
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			{atCap && <p className="alert alert-info">This party has hit {data.limits.expenses} expenses. Delete old ones to add more.</p>}

			<SummaryTiles data={data} money={money} />

			<div className="budget-columns">
				<section className="card" aria-labelledby="budget-settle-heading">
					<div className="card-header">
						<h2 id="budget-settle-heading">Settle up</h2>
						{data.settleUp.length > 0 && <span className="pill pill-gold">{data.settleUp.length} to go</span>}
					</div>
					{data.settleUp.length === 0 ? (
						<p className="budget-muted">{data.expenses.length === 0 ? "Nothing to settle yet." : "Everyone’s square. Merry Christmas! 🎄"}</p>
					) : (
						<>
							<p className="card-lead">The fewest payments that square everyone up. Whoever paid or got paid taps “Mark as paid” once the money has changed hands.</p>
							<ul className="budget-transfers">
								{data.settleUp.map((transfer) => {
									const key = `transfer:${transfer.fromMemberId}:${transfer.toMemberId}`;
									const mine = transfer.fromMemberId === me.id || transfer.toMemberId === me.id;
									return (
										<li key={key} className={mine ? "budget-transfer budget-transfer-mine" : "budget-transfer"}>
											<span className="budget-transfer-who">
												<strong>{nameOf(transfer.fromMemberId)}</strong>
												<span aria-hidden="true"> → </span><span className="visually-hidden"> pays </span>
												<strong>{nameOf(transfer.toMemberId)}</strong>
											</span>
											<span className="budget-transfer-amount">{money(transfer.amountPence)}</span>
											{(mine || isAdmin) && (
												<button type="button" className="btn btn-secondary btn-sm" disabled={busy !== ""} onClick={() => void markPaid(transfer, data)}
													aria-label={`Mark ${nameOf(transfer.fromMemberId)} paying ${nameOf(transfer.toMemberId, "you")} ${money(transfer.amountPence)} as paid`}>
													{busy === key ? "Saving…" : "Mark as paid"}
												</button>
											)}
										</li>
									);
								})}
							</ul>
						</>
					)}
				</section>

				<CategoryBreakdown data={data} money={money} />
			</div>

			<section className="card" aria-labelledby="budget-expenses-heading">
				<div className="card-header">
					<h2 id="budget-expenses-heading">Expenses</h2>
					<span className="pill">{data.expenses.length}</span>
				</div>
				{data.expenses.length === 0 ? (
					<div className="empty-state">
						<span className="empty-state-icon" aria-hidden="true">🧾</span>
						<p>No expenses yet. Paid the venue deposit or a round of mulled wine? Log it here and we’ll work out who owes whom.</p>
						{addButton}
					</div>
				) : (
					<ul className="budget-expenses">
						{data.expenses.map((expense) => {
							const myShare = expense.shares.find((share) => share.memberId === me.id)?.sharePence ?? 0;
							const canEdit = isAdmin || expense.createdByMemberId === me.id;
							return (
								<li key={expense.id} className="budget-expense">
									<span className={`budget-expense-icon budget-cat-${expense.category}`} aria-hidden="true">{categoryEmoji[expense.category]}</span>
									<div className="budget-expense-main">
										<p className="budget-expense-title">{expense.description}</p>
										<p className="budget-muted">
											{nameOf(expense.paidByMemberId)} paid · {categoryLabels[expense.category]} · {expense.splitMode === "equal"
												? `split ${expense.shares.length === 1 ? "1 way" : `${expense.shares.length} ways`}`
												: "exact split"} · {formatShortDate(toIsoDate(new Date(expense.createdAt)))}
										</p>
										{expense.unallocatedPence > 0 && (
											<p className="budget-warning">{money(expense.unallocatedPence)} isn’t assigned to anyone because someone left. {canEdit ? "Edit to re-split it." : "Ask whoever added it to re-split."}</p>
										)}
									</div>
									<div className="budget-expense-side">
										<span className="budget-expense-amount">{money(expense.amountPence)}</span>
										<span className="budget-muted">{myShare > 0 ? `your share ${money(myShare)}` : "not in your share"}</span>
										{canEdit && (
											<span className="budget-expense-actions">
												<button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet({ mode: "edit", expense })}
													aria-label={`Edit ${expense.description}`} disabled={busy !== ""}>Edit</button>
												<button type="button" className="btn btn-ghost btn-sm" onClick={() => removeExpense(expense)}
													aria-label={`Delete ${expense.description}`} disabled={busy !== ""}>
													{busy === `expense:${expense.id}` ? "Deleting…" : "Delete"}
												</button>
											</span>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</section>

			{data.payments.length > 0 && (
				<section className="card" aria-labelledby="budget-payments-heading">
					<div className="card-header">
						<h2 id="budget-payments-heading">Payments made</h2>
						<span className="pill">{data.payments.length}</span>
					</div>
					<ul className="budget-payments">
						{data.payments.map((payment) => {
							const canUndo = isAdmin || [payment.createdByMemberId, payment.fromMemberId, payment.toMemberId].includes(me.id);
							return (
								<li key={payment.id}>
									<span aria-hidden="true">💸</span>
									<span className="budget-payment-text">
										<strong>{nameOf(payment.fromMemberId)}</strong> paid <strong>{nameOf(payment.toMemberId, "you")}</strong> {money(payment.amountPence)}
										<span className="budget-muted"> · {formatShortDate(toIsoDate(new Date(payment.createdAt)))}</span>
									</span>
									{canUndo && (
										<button type="button" className="btn btn-ghost btn-sm" disabled={busy !== ""} onClick={() => undoPayment(payment)}
											aria-label={`Undo payment from ${nameOf(payment.fromMemberId)} to ${nameOf(payment.toMemberId, "you")}`}>
											{busy === `payment:${payment.id}` ? "Undoing…" : "Undo"}
										</button>
									)}
								</li>
							);
						})}
					</ul>
				</section>
			)}

			<PlanSection data={data} money={money} onChanged={reload} />

			{sheet.mode !== "closed" && (
				<ExpenseSheet
					key={sheet.mode === "edit" ? sheet.expense.id : "new"}
					expense={sheet.mode === "edit" ? sheet.expense : undefined}
					currency={currency}
					declinedMemberIds={data.declinedMemberIds}
					onClose={() => setSheet({ mode: "closed" })}
					onSaved={(message) => {
						setSheet({ mode: "closed" });
						setActionError("");
						setStatus(message);
						void reload();
					}}
				/>
			)}
		</div>
	);
}

/**
 * A v4-shaped UUID derived from the transfer and the ledger state it was suggested from. Two people
 * looking at the same suggestion (or one person tapping twice) send the same id, so the server records
 * the payment once; once the ledger changes, new suggestions get new ids.
 */
async function transferRequestId(transfer: Transfer, budget: BudgetResponse): Promise<string> {
	const latestUpdate = budget.expenses.reduce((latest, expense) => Math.max(latest, expense.updatedAt), 0);
	const fingerprint = [
		transfer.fromMemberId, transfer.toMemberId, transfer.amountPence,
		budget.payments.length, budget.payments[0]?.id ?? "", budget.expenses.length, latestUpdate,
	].join("|");
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fingerprint)));
	const hex = [...digest.slice(0, 16)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

interface MoneyProps {
	data: BudgetResponse;
	money: (pence: number) => string;
}

function MyBalanceHero({ data, meId, money, nameOf, action }: MoneyProps & {
	meId: string;
	nameOf: (id: string | null, you?: string) => string;
	action: ReactNode;
}) {
	const balance = data.balances.find((entry) => entry.memberId === meId)?.balancePence ?? 0;
	const myTransfers = data.settleUp.filter((transfer) => transfer.fromMemberId === meId || transfer.toMemberId === meId);
	const tone = balance < 0 ? "owe" : balance > 0 ? "owed" : "square";
	return (
		<section className={`budget-hero budget-hero-${tone}`} aria-labelledby="budget-hero-heading">
			<div className="budget-hero-text">
				<p className="eyebrow">Your kitty</p>
				<h2 id="budget-hero-heading" className="budget-hero-amount">
					{tone === "owe" && <>You owe {money(-balance)}</>}
					{tone === "owed" && <>You’re owed {money(balance)}</>}
					{tone === "square" && <>You’re all square</>}
				</h2>
				<p className="budget-hero-detail">
					{myTransfers.length > 0
						? myTransfers.map((transfer) => transfer.fromMemberId === meId
							? `Pay ${nameOf(transfer.toMemberId)} ${money(transfer.amountPence)}`
							: `${nameOf(transfer.fromMemberId)} pays you ${money(transfer.amountPence)}`).join(" · ")
						: data.expenses.length === 0 ? "Log what people have paid and we’ll keep the maths fair." : "Nothing for you to sort out. Pour yourself a mulled wine. 🍷"}
				</p>
			</div>
			<div className="budget-hero-action">{action}</div>
		</section>
	);
}

function SummaryTiles({ data, money }: MoneyProps) {
	const { totals, budgetPerHeadPence } = data;
	const usage = budgetUsage(totals.perHeadPence, budgetPerHeadPence);
	return (
		<div className="budget-tiles">
			<div className="card budget-tile">
				<span className="stat-label">Total spent</span>
				<span className="stat-value">{money(totals.spentPence)}</span>
				<span className="budget-muted">{data.expenses.length} {data.expenses.length === 1 ? "expense" : "expenses"}</span>
			</div>
			<div className="card budget-tile">
				<span className="stat-label">{sentenceCase(perHeadLabel(totals.perHeadBasis))}</span>
				<span className="stat-value">{money(totals.perHeadPence)}</span>
				<span className="budget-muted">{perHeadBasisText(totals.perHeadPeople, totals.perHeadBasis)}</span>
				{usage.level === "none" ? (
					<span className="budget-muted">No budget set</span>
				) : (
					<>
						<div className={`budget-meter budget-meter-${usage.level}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
							aria-valuenow={Math.min(usage.percent, 100)} aria-valuetext={`${usage.percent}% of the ${money(budgetPerHeadPence ?? 0)} budget per head`}
							aria-label="Spend per head against budget">
							<span style={{ width: `${Math.min(usage.percent, 100)}%` }} />
						</div>
						<span className={`budget-muted budget-usage-${usage.level}`}>
							{usage.level === "over"
								? `${money(totals.perHeadPence - (budgetPerHeadPence ?? 0))} over the ${money(budgetPerHeadPence ?? 0)} budget`
								: `${usage.percent}% of ${money(budgetPerHeadPence ?? 0)} budget`}
						</span>
					</>
				)}
			</div>
			<div className="card budget-tile">
				<span className="stat-label">Planned</span>
				<span className="stat-value">{totals.plannedPence > 0 ? money(totals.plannedPence) : "—"}</span>
				<span className="budget-muted">
					{totals.plannedPence > 0
						? totals.spentPence > totals.plannedPence ? `${money(totals.spentPence - totals.plannedPence)} over plan` : `${money(totals.plannedPence - totals.spentPence)} left in plan`
						: "No plan yet"}
				</span>
			</div>
		</div>
	);
}

function CategoryBreakdown({ data, money }: MoneyProps) {
	const { byCategory, spentPence } = data.totals;
	return (
		<section className="card" aria-labelledby="budget-categories-heading">
			<div className="card-header">
				<h2 id="budget-categories-heading">Where it’s going</h2>
			</div>
			{byCategory.length === 0 ? <p className="budget-muted">Spending by category shows up here.</p> : (
				<>
					<div className="budget-bar" aria-hidden="true">
						{byCategory.map((entry) => (
							<span key={entry.category} className={`budget-cat-${entry.category}`} style={{ flexGrow: entry.amountPence }}
								title={`${categoryLabels[entry.category]}: ${money(entry.amountPence)}`} />
						))}
					</div>
					<ul className="budget-legend">
						{byCategory.map((entry) => (
							<li key={entry.category}>
								<span className={`budget-swatch budget-cat-${entry.category}`} aria-hidden="true" />
								<span><span aria-hidden="true">{categoryEmoji[entry.category]}</span> {categoryLabels[entry.category]}</span>
								<span className="budget-legend-value">
									{money(entry.amountPence)} <span className="budget-muted">({Math.round((entry.amountPence * 100) / spentPence)}%)</span>
								</span>
							</li>
						))}
					</ul>
				</>
			)}
		</section>
	);
}

/** "per person coming" → "Per person coming". */
function sentenceCase(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}
