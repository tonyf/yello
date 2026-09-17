import { useQueryClient } from "@tanstack/react-query";
import { BILLING_FEATURE_IDS, BILLING_PLAN_IDS, BILLING_PLANS } from "@yellobook/server/billing";
import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon, LoaderIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { ruleKeys } from "@/lib/outbound-rule-queries";
import { queryKeys, useBillingStatus } from "@/lib/queries";

export const ORG_PLAN_ID = BILLING_PLAN_IDS.org;

const ORG_PLAN = {
	...BILLING_PLANS.org,
	description: "Manage billing for this organization.",
	features: [
		"Unlimited public agents",
		"Unlimited private agents",
		"Outbound message rules",
		"Org-scoped agents",
		"Members and invitations",
		"Team management",
	],
	highlighted: true,
} as const;

const PERSONAL_PLANS = [
	{
		...BILLING_PLANS.free,
		description: "Start with public and private agents.",
		features: [`${BILLING_PLANS.free.publicAgentLimit} public agent`, "Unlimited private agents"],
	},
	{
		...BILLING_PLANS.standard,
		description: "Run more agents visible to your contacts.",
		features: ["Unlimited public agents", "Unlimited private agents", "Outbound message rules"],
		highlighted: true,
	},
	{
		...ORG_PLAN,
		description: "Create organizations with Teams on your personal account.",
		features: [
			"Unlimited public agents",
			"Unlimited private agents",
			"Outbound message rules",
			"Org-scoped agents",
			"Organization creation",
		],
	},
] as const;

const ORG_PLANS = [ORG_PLAN];

export function hasBillingRole(scope: Scope) {
	if (scope.type === "personal") return true;

	return scope.canManage;
}

/**
 * Make the given organization the session's active scope before reading or
 * mutating its billing — the Autumn plugin resolves the customer from the
 * active organization, never from a request parameter. Resolves true once
 * the switch (and customer refetch) has settled.
 */
export function useEnsureActiveOrganization(organizationId: string, enabled = true) {
	const { data: session, isPending } = authClient.useSession();
	const { refetch } = useCustomer();
	const [settledOrganizationId, setSettledOrganizationId] = useState<string | null>(null);
	const isActive = session?.session.activeOrganizationId === organizationId;

	useEffect(() => {
		if (!enabled || isPending) return;

		if (isActive) return;

		let cancelled = false;
		void authClient.organization
			.setActive({ organizationId })
			.then(() => refetch())
			.finally(() => {
				if (!cancelled) setSettledOrganizationId(organizationId);
			});

		return () => {
			cancelled = true;
		};
	}, [enabled, isPending, isActive, organizationId, refetch]);

	return enabled && !isPending && (isActive || settledOrganizationId === organizationId);
}

/**
 * Billing for the session's active scope. The Autumn Better Auth plugin
 * resolves the customer from the session (active organization, else the
 * personal user), so this card never passes a scope to the billing calls —
 * switching scope means switching the active organization first.
 */
export function BillingCard({ scope, canManage }: { scope: Scope; canManage: boolean }) {
	const queryClient = useQueryClient();
	const { data: session } = authClient.useSession();
	const billingStatus = useBillingStatus(session?.user.id, scope.type === "organization" ? scope.id : null);
	const status = billingStatus.data;

	const publicAgentUsage = describePublicAgentUsage(billingStatus);

	const title = scope.type === "personal" ? "Personal" : scope.name;

	const description =
		scope.type === "personal" ? "Your personal billing scope" : `@${scope.slug} organization billing`;

	const { data: customer, isLoading, error, attach, updateSubscription, openCustomerPortal, refetch } = useCustomer();
	const [pendingPlanId, setPendingPlanId] = useState<string | null>(null);
	const [openingPortal, setOpeningPortal] = useState(false);
	const seatInputId = useId();
	const [seatCount, setSeatCount] = useState<string | null>(null);
	const purchasedSeats = customer?.balances?.[BILLING_FEATURE_IDS.seats]?.granted ?? 0;
	const minimumSeats = Math.max(BILLING_PLANS.org.minimumSeats, status?.organizationMembers ?? 0);
	const seats = Number(seatCount ?? Math.max(minimumSeats, purchasedSeats));
	const validSeats = Number.isSafeInteger(seats) && seats >= minimumSeats;

	// A client billing error does not establish the server’s entitlement policy.
	const billingUnavailable = !!error;

	const subscription = primarySubscription(customer);

	const currentPlanId = customer ? (subscription?.planId ?? BILLING_PLAN_IDS.free) : null;
	const plans = scope.type === "organization" ? ORG_PLANS : PERSONAL_PLANS;

	async function handleSelectPlan(planId: string) {
		if (planId === ORG_PLAN_ID && !validSeats) return;
		setPendingPlanId(planId);

		try {
			const params = {
				planId,
				featureQuantities:
					planId === ORG_PLAN_ID ? [{ featureId: BILLING_FEATURE_IDS.seats, quantity: seats }] : undefined,
			};

			if (planId === ORG_PLAN_ID && currentPlanId === planId) {
				await updateSubscription(params);
			} else {
				await attach(params);
			}

			await Promise.all([
				refetch(),
				queryClient.invalidateQueries({ queryKey: queryKeys.billing.all() }),
				queryClient.invalidateQueries({ queryKey: ruleKeys.all() }),
			]);
			toast.success("Plan updated");
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to update plan");
		} finally {
			setPendingPlanId(null);
		}
	}

	async function handleManageBilling() {
		setOpeningPortal(true);

		try {
			await openCustomerPortal({ returnUrl: window.location.href });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to open billing portal");
			setOpeningPortal(false);
		}
	}

	return (
		<Card>
			<CardHeader>
				<div className="flex items-start justify-between gap-4">
					<div className="space-y-1.5">
						<CardTitle>{title}</CardTitle>
						<CardDescription>{description}</CardDescription>
					</div>
					{scope.type === "organization" && (
						<Badge variant="secondary" className="capitalize">
							{scope.role}
						</Badge>
					)}
				</div>
			</CardHeader>
			<BillingScopeContent
				billingUnavailable={billingUnavailable}
				isLoading={isLoading}
				customer={customer}
				currentPlanId={currentPlanId}
				subscription={subscription}
				publicAgentUsage={publicAgentUsage}
				billingStatus={billingStatus}
				status={status}
				scope={scope}
				purchasedSeats={purchasedSeats}
				canManage={canManage}
				plans={plans}
				pendingPlanId={pendingPlanId}
				validSeats={validSeats}
				seatInputId={seatInputId}
				minimumSeats={minimumSeats}
				seatCount={seatCount}
				setSeatCount={setSeatCount}
				seats={seats}
				handleSelectPlan={handleSelectPlan}
			/>
			{canManage && !!customer && currentPlanId !== BILLING_PLAN_IDS.free && !billingUnavailable && (
				<CardFooter className="border-t px-6 py-4">
					<Button variant="outline" size="sm" onClick={handleManageBilling} disabled={openingPortal}>
						{openingPortal ? <LoaderIcon className="animate-spin" /> : <CreditCardIcon />}
						Manage billing
					</Button>
				</CardFooter>
			)}
			{!canManage && !billingUnavailable && (
				<CardFooter className="border-t px-6 py-4">
					<p className="text-sm text-muted-foreground">Only owners and admins can change this plan.</p>
				</CardFooter>
			)}
		</Card>
	);
}

function BillingScopeContent({
	billingUnavailable,
	isLoading,
	customer,
	currentPlanId,
	subscription,
	publicAgentUsage,
	billingStatus,
	status,
	scope,
	purchasedSeats,
	canManage,
	plans,
	pendingPlanId,
	validSeats,
	seatInputId,
	minimumSeats,
	seatCount,
	setSeatCount,
	seats,
	handleSelectPlan,
}: {
	billingUnavailable: boolean;
	isLoading: boolean;
	customer: ReturnType<typeof useCustomer>["data"];
	currentPlanId: string | null;
	subscription: NonNullable<ReturnType<typeof useCustomer>["data"]>["subscriptions"][number] | null | undefined;
	publicAgentUsage: string;
	billingStatus: ReturnType<typeof useBillingStatus>;
	status: ReturnType<typeof useBillingStatus>["data"];
	scope: Scope;
	purchasedSeats: number;
	canManage: boolean;
	plans: readonly ((typeof PERSONAL_PLANS)[number] | typeof ORG_PLAN)[];
	pendingPlanId: string | null;
	validSeats: boolean;
	seatInputId: string;
	minimumSeats: number;
	seatCount: string | null;
	setSeatCount: (value: string) => void;
	seats: number;
	handleSelectPlan: (planId: string) => Promise<void>;
}) {
	return (
		<CardContent className="space-y-6">
			{billingUnavailable ? (
				<p className="text-sm text-muted-foreground">
					Billing details are unavailable. Your plan and limits could not be checked.
				</p>
			) : isLoading || !customer ? (
				<div className="flex items-center justify-center py-6">
					<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
				</div>
			) : (
				<>
					<BillingUsageSummary
						currentPlanId={currentPlanId}
						subscription={subscription}
						publicAgentUsage={publicAgentUsage}
						billingStatus={billingStatus}
						status={status}
					/>

					<p className="text-sm text-muted-foreground">
						Every plan includes connections, data-sharing rules, and saved conversations. You can join an
						organization when invited on any plan. Creating an organization requires Teams on your personal
						account.
					</p>
					{scope.type === "organization" && status?.organizationMembers != null && (
						<p className="text-sm text-muted-foreground">
							{status.organizationMembers} {status.organizationMembers === 1 ? "member" : "members"} ·{" "}
							{purchasedSeats} purchased seats. Each member needs a seat.
						</p>
					)}
					{canManage && (
						<div className={scope.type === "organization" ? "grid gap-4" : "grid gap-4 md:grid-cols-3"}>
							{plans.map((plan) => {
								const isCurrent = currentPlanId === plan.id;
								const isPending = pendingPlanId === plan.id;

								return (
									<BillingPlanCard
										key={plan.id}
										plan={plan}
										isCurrent={isCurrent}
										validSeats={validSeats}
										seatInputId={seatInputId}
										minimumSeats={minimumSeats}
										seatCount={seatCount}
										purchasedSeats={purchasedSeats}
										setSeatCount={setSeatCount}
										pendingPlanId={pendingPlanId}
										seats={seats}
										scope={scope}
										handleSelectPlan={handleSelectPlan}
										isPending={isPending}
									/>
								);
							})}
						</div>
					)}
				</>
			)}
		</CardContent>
	);
}

function BillingUsageSummary({
	currentPlanId,
	subscription,
	publicAgentUsage,
	billingStatus,
	status,
}: {
	currentPlanId: string | null;
	subscription: NonNullable<ReturnType<typeof useCustomer>["data"]>["subscriptions"][number] | null | undefined;
	publicAgentUsage: string;
	billingStatus: ReturnType<typeof useBillingStatus>;
	status: ReturnType<typeof useBillingStatus>["data"];
}) {
	return (
		<div className="flex flex-wrap items-center gap-x-8 gap-y-4">
			<div>
				<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Plan</p>
				<p className="text-lg font-semibold capitalize">
					{Object.values(BILLING_PLANS).find((plan) => plan.id === currentPlanId)?.name ??
						subscription?.plan?.name ??
						currentPlanId}
				</p>
			</div>
			<div>
				<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Public agents</p>
				<p className="text-lg font-semibold">{publicAgentUsage}</p>
				<p className="text-xs text-muted-foreground">
					Public agents used / allowance. These are profiles with Contacts visibility, including persistent
					profiles. Private agents are unlimited.
				</p>
				{(billingStatus.isError || status?.available === false) && (
					<Button
						variant="outline"
						size="sm"
						disabled={billingStatus.isFetching}
						onClick={() => void billingStatus.refetch()}
					>
						Refresh usage
					</Button>
				)}
			</div>
		</div>
	);
}

function BillingPlanCard({
	plan,
	isCurrent,
	validSeats,
	seatInputId,
	minimumSeats,
	seatCount,
	purchasedSeats,
	setSeatCount,
	pendingPlanId,
	seats,
	scope,
	handleSelectPlan,
	isPending,
}: {
	plan: (typeof PERSONAL_PLANS)[number] | typeof ORG_PLAN;
	isCurrent: boolean;
	validSeats: boolean;
	seatInputId: string;
	minimumSeats: number;
	seatCount: string | null;
	purchasedSeats: number;
	setSeatCount: (value: string) => void;
	pendingPlanId: string | null;
	seats: number;
	scope: Scope;
	handleSelectPlan: (planId: string) => Promise<void>;
	isPending: boolean;
}) {
	return (
		<Card key={plan.id} className={"highlighted" in plan && plan.highlighted ? "border-primary" : undefined}>
			<CardHeader>
				<div className="flex items-center justify-between">
					<CardTitle>{plan.name}</CardTitle>
					{isCurrent && <Badge>Current</Badge>}
				</div>
				<div className="flex items-baseline gap-1">
					<span className="text-2xl font-semibold">${plan.monthlyPrice}</span>
					<span className="text-sm text-muted-foreground">{plan.id === ORG_PLAN_ID ? "/seat/mo" : "/mo"}</span>
				</div>
				<CardDescription>{plan.description}</CardDescription>
				{plan.id === ORG_PLAN_ID && (
					<p className="text-sm text-muted-foreground">
						{BILLING_PLANS.org.minimumSeats} seats minimum · $
						{BILLING_PLANS.org.monthlyPrice * BILLING_PLANS.org.minimumSeats}/month minimum
					</p>
				)}
			</CardHeader>
			<CardContent>
				<ul className="space-y-2 text-sm">
					{plan.features.map((feature) => (
						<li key={feature} className="flex items-center gap-2">
							<CheckIcon className="size-4 text-primary" />
							{feature}
						</li>
					))}
				</ul>
				{plan.id === ORG_PLAN_ID && (
					<p className="mt-3 text-sm text-muted-foreground">
						Org-scoped agents are visible only to members of their organization.
					</p>
				)}
				{plan.id === ORG_PLAN_ID && (
					<BillingSeatField
						validSeats={validSeats}
						seatInputId={seatInputId}
						minimumSeats={minimumSeats}
						seatCount={seatCount}
						purchasedSeats={purchasedSeats}
						setSeatCount={setSeatCount}
						pendingPlanId={pendingPlanId}
						seats={seats}
					/>
				)}
				{scope.type === "personal" && plan.id === ORG_PLAN_ID && (
					<p className="mt-3 text-sm text-muted-foreground">
						Each organization has its own subscription, billed separately from your personal account.
					</p>
				)}
			</CardContent>
			<CardFooter className="mt-auto">
				<Button
					className="w-full"
					variant={"highlighted" in plan && plan.highlighted ? "default" : "outline"}
					disabled={
						pendingPlanId !== null ||
						(plan.id === ORG_PLAN_ID ? !validSeats || (isCurrent && seats === purchasedSeats) : isCurrent)
					}
					onClick={() => handleSelectPlan(plan.id)}
				>
					{isPending && <LoaderIcon className="animate-spin" />}
					{isCurrent
						? plan.id === ORG_PLAN_ID && seats !== purchasedSeats
							? "Update seats"
							: "Current plan"
						: "Choose plan"}
				</Button>
			</CardFooter>
		</Card>
	);
}

function BillingSeatField({
	validSeats,
	seatInputId,
	minimumSeats,
	seatCount,
	purchasedSeats,
	setSeatCount,
	pendingPlanId,
	seats,
}: {
	validSeats: boolean;
	seatInputId: string;
	minimumSeats: number;
	seatCount: string | null;
	purchasedSeats: number;
	setSeatCount: (value: string) => void;
	pendingPlanId: string | null;
	seats: number;
}) {
	return (
		<FieldGroup className="mt-4">
			<Field data-invalid={!validSeats}>
				<FieldLabel htmlFor={seatInputId}>Seats</FieldLabel>
				<Input
					id={seatInputId}
					type="number"
					min={minimumSeats}
					step={1}
					value={seatCount ?? String(Math.max(minimumSeats, purchasedSeats))}
					onChange={(event) => setSeatCount(event.target.value)}
					aria-invalid={!validSeats}
					aria-describedby={`${seatInputId}-description`}
					disabled={pendingPlanId !== null}
				/>
				<FieldDescription id={`${seatInputId}-description`}>
					{validSeats
						? `$${seats * BILLING_PLANS.org.monthlyPrice}/month for ${seats} seats`
						: `Enter a whole number of at least ${minimumSeats} seats.`}
				</FieldDescription>
			</Field>
		</FieldGroup>
	);
}

function describePublicAgentUsage({ data: status, isError }: ReturnType<typeof useBillingStatus>) {
	if (isError) return "Unavailable";

	if (!status) return "Loading…";

	if (!status.available) return `${status.publicAgents.used} / Unavailable`;
	const limit = status.publicAgents.unlimited ? "Unlimited" : (status.publicAgents.limit ?? "Unavailable");

	return `${status.publicAgents.used} / ${limit}`;
}

function primarySubscription(customer: ReturnType<typeof useCustomer>["data"]) {
	if (!customer) return null;

	return customer.subscriptions.find((sub) => !sub.addOn) ?? customer.subscriptions[0];
}
