import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { venueCategoryLabel } from "../../shared/venue-profile.ts";
import { useAuth } from "../auth/auth-context";
import { SignInForm } from "../auth/SignInForm";
import { Link } from "../components/Link";
import { errorMessage } from "../lib/api";
import { formatTimestamp } from "../lib/format";
import { useDocumentTitle } from "../lib/hooks";
import {
	assignVenueOwner, compVenue, decideClaim, fetchAdminQueue, fetchAdminVenues, fetchBusinessMe, fetchSiteAdmins, grantSiteAdmin, reviewVenue,
	revokeSiteAdmin, type AdminQueue, type AdminVenue, type ManagedVenueDto, type RoleAuditEntry, type SiteAdmin,
} from "./business-api";
import { claimMethodLabel, reviewReasonLabel, subscriptionStatusLabel, venueStatusLabel, venueStatusPillClass } from "./venue-labels";
import "./business.css";

/** `/business/admin` — site admins: claim and new-venue review, listing comps, site admin roles. */
export function BusinessAdminPage() {
	useDocumentTitle("Site admin · Christmas Do");
	const { user } = useAuth();
	const [allowed, setAllowed] = useState<boolean>();

	useEffect(() => {
		if (!user) return;
		let cancelled = false;
		fetchBusinessMe().then((me) => { if (!cancelled) setAllowed(me.isSiteAdmin); }).catch(() => { if (!cancelled) setAllowed(false); });
		return () => { cancelled = true; };
	}, [user]);

	if (user === undefined || (user && allowed === undefined)) {
		return <div className="page"><p className="loading-card" role="status">Checking who you are…</p></div>;
	}
	if (user === null) {
		return <div className="page business-narrow"><section className="card"><SignInForm heading="Sign in" returnTo="/business/admin" /></section></div>;
	}
	if (!allowed) {
		return (
			<div className="page business-narrow">
				<p className="alert alert-error" role="alert">This page is for Christmas Do site admins.</p>
				<Link to="/business" className="btn btn-secondary">For venues</Link>
			</div>
		);
	}
	return (
		<div className="page business-page">
			<p className="eyebrow">Site admin</p>
			<h1>Venue review</h1>
			<div className="stack">
				<ReviewQueue />
				<VenueSearch />
				<SiteAdmins currentUserId={user.id} />
			</div>
		</div>
	);
}

function VenueSummary({ venue }: { venue: ManagedVenueDto }) {
	return (
		<div>
			<p className="business-admin-name">{venue.name}</p>
			<p className="business-muted">
				{venueCategoryLabel(venue.venueType, venue.category)}
				{venue.address ? ` · ${venue.address}` : ""}
			</p>
			<p className="business-muted business-break">
				{venue.website ? <a href={venue.website} target="_blank" rel="noreferrer">{venue.website}</a> : "No website"}
				{venue.sourceKey ? ` · ${venue.sourceKey}` : " · not in map data"}
			</p>
		</div>
	);
}

function ReviewQueue() {
	const [queue, setQueue] = useState<AdminQueue>();
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");
	const [transfer, setTransfer] = useState<Record<string, boolean>>({});
	const [override, setOverride] = useState<Record<string, boolean>>({});

	const load = useCallback(() => {
		fetchAdminQueue().then(setQueue).catch((caught) => setError(errorMessage(caught, "Could not load the queue.")));
	}, []);
	useEffect(load, [load]);

	const act = async (action: () => Promise<unknown>, done: string) => {
		setError("");
		setStatus("");
		try {
			await action();
			setStatus(done);
			load();
		} catch (caught) {
			setError(errorMessage(caught, "That didn’t work. Please try again."));
		}
	};

	return (
		<section className="card" aria-labelledby="admin-queue-heading">
			<h2 id="admin-queue-heading">Waiting for review</h2>
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			<p role="status" aria-live="polite" className="business-saved">{status}</p>
			{!queue && !error && <p role="status">Loading…</p>}
			{queue && queue.claims.length === 0 && queue.venues.length === 0 && <p className="business-muted">Nothing to review.</p>}
			{queue && queue.claims.length > 0 && (
				<>
					<h3>Claims</h3>
					<ul className="business-admin-list">
						{queue.claims.map((claim) => (
							<li key={claim.id} className="business-admin-item">
								<VenueSummary venue={claim.venue} />
								<p>
									<strong className="business-break">{claim.claimant.email}</strong>
									{claim.claimant.displayName ? ` (${claim.claimant.displayName})` : ""} · {formatTimestamp(claim.createdAt)}
								</p>
								<p className="business-muted">Why it’s here: {claimMethodLabel[claim.method as keyof typeof claimMethodLabel] ?? claim.method}</p>
								{claim.note && <p className="business-note">“{claim.note}”</p>}
								{claim.venueHasOwner && (
									<label className="business-checkbox">
										<input
											type="checkbox"
											checked={transfer[claim.id] ?? false}
											onChange={(event) => setTransfer({ ...transfer, [claim.id]: event.target.checked })}
										/>
										<span>Already has an owner: transfer ownership to this claimant</span>
									</label>
								)}
								<label className="business-checkbox">
									<input
										type="checkbox"
										checked={override[claim.id] ?? false}
										onChange={(event) => setOverride({ ...override, [claim.id]: event.target.checked })}
									/>
									<span>Allow more than the usual venue limit for this account</span>
								</label>
								<div className="cluster">
									<button type="button" className="btn btn-primary btn-sm" onClick={() => act(() => decideClaim(claim.id, "approve", { transferOwnership: transfer[claim.id], overrideLimit: override[claim.id] }), "Claim approved.")}>Approve</button>
									<button type="button" className="btn btn-danger btn-sm" onClick={() => act(() => decideClaim(claim.id, "reject"), "Claim rejected.")}>Reject</button>
								</div>
							</li>
						))}
					</ul>
				</>
			)}
			{queue && queue.venues.length > 0 && (
				<>
					<h3>Venues to review</h3>
					<ul className="business-admin-list">
						{queue.venues.map(({ venue, creatorEmail }) => (
							<li key={venue.id} className="business-admin-item">
								<VenueSummary venue={venue} />
								<p className="business-muted">Why it’s here: {venue.review.reason ? reviewReasonLabel[venue.review.reason] : "Waiting for review"}
									{venue.review.reviewedAt ? ` · last approved ${formatTimestamp(venue.review.reviewedAt)}` : " · never published"}</p>
								{venue.description && <p className="business-note">{venue.description}</p>}
								<p className="business-muted">
									Added by <span className="business-break">{creatorEmail ?? "a deleted account"}</span> ·{" "}
									<a href={`https://www.openstreetmap.org/?mlat=${venue.lat}&mlon=${venue.lon}#map=17/${venue.lat}/${venue.lon}`} target="_blank" rel="noreferrer">View map</a>
								</p>
								<div className="cluster">
									<button type="button" className="btn btn-primary btn-sm" onClick={() => act(() => reviewVenue(venue.id, "approve"), "Venue approved.")}>Approve</button>
									<button type="button" className="btn btn-danger btn-sm" onClick={() => act(() => reviewVenue(venue.id, "reject"), "Venue rejected.")}>Reject</button>
								</div>
							</li>
						))}
					</ul>
				</>
			)}
		</section>
	);
}

function VenueSearch() {
	const id = useId();
	const [query, setQuery] = useState("");
	const [venues, setVenues] = useState<AdminVenue[]>();
	const [error, setError] = useState("");

	const search = useCallback((text: string) => {
		fetchAdminVenues(text).then((data) => setVenues(data.venues)).catch((caught) => setError(errorMessage(caught, "Could not load venues.")));
	}, []);
	useEffect(() => search(""), [search]);

	const toggleComp = async (venue: ManagedVenueDto) => {
		try {
			await compVenue(venue.id, venue.listing.status !== "comped");
			search(query.trim()); // reload: comping can change the venue's billing too
		} catch (caught) {
			setError(errorMessage(caught, "Could not change the listing."));
		}
	};

	return (
		<section className="card" aria-labelledby="admin-venues-heading">
			<h2 id="admin-venues-heading">Venues</h2>
			<form className="business-locate" onSubmit={(event: FormEvent) => { event.preventDefault(); setError(""); search(query.trim()); }}>
				<label htmlFor={`${id}-q`} className="visually-hidden">Search venues by name</label>
				<input id={`${id}-q`} className="input" placeholder="Search by name" value={query} maxLength={100} onChange={(event) => setQuery(event.target.value)} />
				<button type="submit" className="btn btn-secondary">Search</button>
			</form>
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			{venues && venues.length === 0 && <p className="business-muted">No venues found.</p>}
			<ul className="business-admin-list">
				{venues?.map(({ venue, ownerEmail, billing }) => (
					<li key={venue.id} className="business-admin-item">
						<div className="business-venue-head">
							<VenueSummary venue={venue} />
							<span className={venueStatusPillClass(venue.status)}>{venueStatusLabel[venue.status]}</span>
						</div>
						<p className="business-muted">
							Owner: <span className="business-break">{ownerEmail ?? "none"}</span> · Listing: {venue.listing.status}
							{venue.listing.live ? " (live in search)" : ""}
							{venue.review.changedSinceReview ? ` · edited since last review (${formatTimestamp(venue.updatedAt)})` : ""}
						</p>
						<p className="business-muted">{adminBillingLine(billing)}</p>
						<AssignOwner venue={venue} onAssigned={() => search(query.trim())} />
						<label className="business-checkbox">
							<input type="checkbox" checked={venue.listing.status === "comped"} onChange={() => toggleComp(venue)} />
							<span>Comp listing (free)</span>
						</label>
					</li>
				))}
			</ul>
		</section>
	);
}

const endedReasonLabel = {
	duplicate: "cancelled as a duplicate",
	payer_gone: "cancelled: payer's account or venue deleted",
	comped: "won't renew (comped)",
	rejected: "won't renew (not approved)",
} as const;

/** "Billing: active, renews Fri 18 Dec · paid by x@y (no longer manages it) · test mode". */
function adminBillingLine(billing: AdminVenue["billing"]): string {
	if (!billing) return "Billing: never subscribed";
	const parts = [`Billing: ${subscriptionStatusLabel[billing.status]}`];
	if (billing.currentPeriodEnd && !["canceled", "incomplete_expired"].includes(billing.status)) {
		parts[0] += `, ${billing.cancelAtPeriodEnd ? "ends" : "renews"} ${formatTimestamp(billing.currentPeriodEnd)}`;
	}
	parts.push(billing.payerEmail ? `paid by ${billing.payerEmail}${billing.payerManagesVenue ? "" : " (no longer manages it)"}` : "payer's account deleted");
	if (billing.endedReason) parts.push(endedReasonLabel[billing.endedReason]);
	if (billing.refundStatus === "refunded") parts.push("refunded");
	if (billing.refundStatus === "failed") parts.push("REFUND FAILED: refund it in Stripe");
	if (billing.duplicates) parts.push(`${billing.duplicates} duplicate subscription${billing.duplicates === 1 ? "" : "s"} cancelled`);
	if (billing.testMode) parts.push("test mode");
	return parts.join(" · ");
}

function AssignOwner({ venue, onAssigned }: { venue: ManagedVenueDto; onAssigned: () => void }) {
	const id = useId();
	const [email, setEmail] = useState("");
	const [overrideLimit, setOverrideLimit] = useState(false);
	const [message, setMessage] = useState("");
	const submit = async (event: FormEvent) => {
		event.preventDefault();
		setMessage("");
		try {
			await assignVenueOwner(venue.id, email.trim(), overrideLimit);
			setEmail("");
			setMessage("Owner assigned.");
			onAssigned();
		} catch (caught) {
			setMessage(errorMessage(caught, "Could not assign that owner."));
		}
	};
	return (
		<details>
			<summary>Assign an owner</summary>
			<form className="stack" onSubmit={submit}>
				<label htmlFor={`${id}-owner`} className="field-hint">Email of an existing account (replaces the current owner)</label>
				<div className="business-locate">
					<input id={`${id}-owner`} className="input" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
					<button type="submit" className="btn btn-secondary btn-sm">Assign</button>
				</div>
				<label className="business-checkbox">
					<input type="checkbox" checked={overrideLimit} onChange={(event) => setOverrideLimit(event.target.checked)} />
					<span>Allow more than the usual venue limit</span>
				</label>
				<p role="status" aria-live="polite" className="business-saved">{message}</p>
			</form>
		</details>
	);
}

const auditLabel: Record<RoleAuditEntry["action"], string> = {
	grant: "made site admin",
	revoke: "removed as site admin",
	account_deleted: "deleted their account (admin role removed)",
};

function SiteAdmins({ currentUserId }: { currentUserId: string }) {
	const id = useId();
	const [data, setData] = useState<{ admins: SiteAdmin[]; audit: RoleAuditEntry[] }>();
	const [email, setEmail] = useState("");
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");

	const load = useCallback(() => {
		fetchSiteAdmins().then(setData).catch((caught) => setError(errorMessage(caught, "Could not load site admins.")));
	}, []);
	useEffect(load, [load]);

	const grant = async (event: FormEvent) => {
		event.preventDefault();
		setError("");
		setStatus("");
		try {
			await grantSiteAdmin(email.trim());
			setStatus(`${email.trim()} is now a site admin.`);
			setEmail("");
			load();
		} catch (caught) {
			setError(errorMessage(caught, "Could not add that admin."));
		}
	};

	const revoke = async (admin: SiteAdmin) => {
		const self = admin.userId === currentUserId;
		if (!window.confirm(self ? "Remove your own site admin access?" : `Remove ${admin.email} as a site admin?`)) return;
		setError("");
		setStatus("");
		try {
			await revokeSiteAdmin(admin.userId);
			if (self) {
				window.location.assign("/business");
				return;
			}
			setStatus(`${admin.email} is no longer a site admin.`);
			load();
		} catch (caught) {
			setError(errorMessage(caught, "Could not remove that admin."));
		}
	};

	return (
		<section className="card" aria-labelledby="admin-roles-heading">
			<h2 id="admin-roles-heading">Site admins</h2>
			{error && <p className="alert alert-error" role="alert">{error}</p>}
			<p role="status" aria-live="polite" className="business-saved">{status}</p>
			<ul className="business-admin-list">
				{data?.admins.map((admin) => (
					<li key={admin.userId} className="business-admin-row">
						<span className="business-break">
							{admin.email}{admin.userId === currentUserId ? " (you)" : ""}
							<span className="business-muted"> · since {formatTimestamp(admin.grantedAt)}{admin.grantedByEmail ? ` by ${admin.grantedByEmail}` : ""}</span>
						</span>
						<button type="button" className="btn btn-ghost btn-sm" onClick={() => revoke(admin)} disabled={data.admins.length <= 1}>Remove</button>
					</li>
				))}
			</ul>
			<form className="stack" onSubmit={grant}>
				<div className="field">
					<label htmlFor={`${id}-email`}>Add a site admin</label>
					<p className="field-hint" id={`${id}-email-hint`}>They must have signed in to Christmas Do at least once.</p>
					<div className="business-locate">
						<input id={`${id}-email`} className="input" type="email" required value={email} aria-describedby={`${id}-email-hint`} onChange={(event) => setEmail(event.target.value)} />
						<button type="submit" className="btn btn-secondary">Add</button>
					</div>
				</div>
			</form>
			{data && data.audit.length > 0 && (
				<details className="business-audit">
					<summary>Recent changes</summary>
					<ul>
						{data.audit.map((entry) => (
							<li key={entry.id}>
								{formatTimestamp(entry.createdAt)}: <span className="business-break">{entry.targetEmail ?? "a deleted account"}</span> {auditLabel[entry.action]}
								{entry.action !== "account_deleted" && <> by <span className="business-break">{entry.actorEmail ?? "a deleted account"}</span></>}
							</li>
						))}
					</ul>
				</details>
			)}
		</section>
	);
}
