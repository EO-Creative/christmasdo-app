import { budgetUsage, perHeadLabel } from "../../shared/budget.ts";
import { Link } from "../components/Link";
import { formatMoney } from "../lib/format";
import { usePartyContext } from "../party/party-context";
import { useBudget } from "./use-budget";
import "./budget.css";

/** "At a glance": "£1,240 spent · £44/head of £50 budget · you owe £12.30". */
export function BudgetOverviewCard() {
	const { me, tabHref } = usePartyContext();
	const { data, error } = useBudget();

	if (error) return <p className="glance-muted">{error}</p>;
	if (!data) return <p className="glance-muted" role="status">Counting the kitty…</p>;

	const money = (pence: number) => formatMoney(pence, data.currency);
	if (data.expenses.length === 0) {
		return (
			<div className="glance-empty">
				<p>No expenses yet. Log deposits and rounds as they happen and we’ll split them fairly.</p>
				<Link to={tabHref("budget")} className="btn btn-primary btn-sm">Add an expense</Link>
			</div>
		);
	}

	const { totals, budgetPerHeadPence } = data;
	const usage = budgetUsage(totals.perHeadPence, budgetPerHeadPence);
	const balance = data.balances.find((entry) => entry.memberId === me?.id)?.balancePence ?? 0;
	const parts = [
		`${money(totals.spentPence)} spent`,
		`${money(totals.perHeadPence)} ${perHeadLabel(totals.perHeadBasis)}${budgetPerHeadPence !== null ? ` of ${money(budgetPerHeadPence)} budget` : ""}`,
		...(me ? [balance < 0 ? `you owe ${money(-balance)}` : balance > 0 ? `you’re owed ${money(balance)}` : "you’re all square"] : []),
	];

	return (
		<div className="budget-glance">
			<p className="budget-glance-line">{parts.join(" · ")}</p>
			{usage.level !== "none" && (
				<div className={`budget-meter budget-meter-${usage.level}`} role="progressbar" aria-valuemin={0} aria-valuemax={100}
					aria-valuenow={Math.min(usage.percent, 100)} aria-label="Spend per head against budget"
					aria-valuetext={`${usage.percent}% of the budget per head`}>
					<span style={{ width: `${Math.min(usage.percent, 100)}%` }} />
				</div>
			)}
			{data.settleUp.length > 0 ? (
				<Link to={tabHref("budget")} className="btn btn-secondary btn-sm">
					{balance < 0 ? "Settle up" : `${data.settleUp.length} ${data.settleUp.length === 1 ? "payment" : "payments"} to settle`}
				</Link>
			) : <p className="glance-muted">Everyone’s square. 🎄</p>}
		</div>
	);
}
