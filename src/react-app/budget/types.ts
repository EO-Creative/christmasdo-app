/** Client shapes of GET /api/parties/:partyId/budget (see src/worker/routes/budget.ts). */
import type { ExpenseCategory, ExpenseSplitMode, MemberBalance, PerHeadBasis, Share, Transfer } from "../../shared/budget.ts";

export interface Expense {
	id: string;
	description: string;
	amountPence: number;
	category: ExpenseCategory;
	splitMode: ExpenseSplitMode;
	paidByMemberId: string;
	createdByMemberId: string | null;
	createdAt: number;
	updatedAt: number;
	shares: Share[];
	unallocatedPence: number;
}

export interface Payment {
	id: string;
	fromMemberId: string;
	toMemberId: string;
	amountPence: number;
	createdByMemberId: string | null;
	createdAt: number;
}

export interface PlanLine {
	id: string;
	label: string;
	estimatedPence: number;
	category: ExpenseCategory;
}

export interface BudgetResponse {
	currency: string;
	budgetPerHeadPence: number | null;
	memberCount: number;
	/** Members whose RSVP is "no" (not included in new equal splits by default). */
	declinedMemberIds: string[];
	expenses: Expense[];
	payments: Payment[];
	balances: MemberBalance[];
	settleUp: Transfer[];
	totals: {
		spentPence: number;
		perHeadPence: number;
		/** What perHeadPence divides by: the Guests headcount when anyone has said yes. */
		perHeadPeople: number;
		perHeadBasis: PerHeadBasis;
		plannedPence: number;
		byCategory: { category: ExpenseCategory; amountPence: number }[];
	};
	plan: PlanLine[];
	limits: { expenses: number; payments: number; planLines: number };
}

/** Body of POST /expenses and PUT /expenses/:id. */
export type ExpenseInput = {
	description: string;
	amountPence: number;
	category: ExpenseCategory;
	paidByMemberId: string;
} & ({ splitMode: "equal"; memberIds: string[] } | { splitMode: "exact"; shares: Share[] });
