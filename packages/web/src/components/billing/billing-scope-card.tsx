import { useQueryClient } from "@tanstack/react-query";
import { BILLING_FEATURE_IDS, BILLING_PLAN_IDS, BILLING_PLANS } from "@yellobook/server/billing";
import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon } from "lucide-react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { authClient } from "@/lib/auth-client";
import { ruleKeys } from "@/lib/outbound-rule-queries";
import { queryKeys, useBillingStatus } from "@/lib/queries";

export const ORG_PLAN_ID = BILLING_PLAN_IDS.org;

const ORG_PLAN = {
	...BILLING_PLANS.org,
	description: "Manage billing for this organization.",
	features: [
		"Unlimited persistent agents",
		"Unlimited temporary agents",
		"Outbound message rules",
		"Unlimited chat history",
		"Org-scoped agents",
		"Members and invitations",
		"Team management",
	],
	highlighted: true,
} as const;

const PERSONAL_PLANS = [
	{
		...BILLING_PLANS.free,
		description: "Start with persistent and temporary agents.",
		features: [
			`${BILLING_PLANS.free.persistentAgentLimit ?? "Unlimited"} persistent agents`,
			"Unlimited temporary agents",
			"10 days of chat history",
		],
	},
	{
		...BILLING_PLANS.standard,
		description: "Add outbound rules and full chat history.",
		features: [
			"Unlimited persistent agents",
			"Unlimited temporary agents",
			"Outbound message rules",
			"Unlimited chat history",
		],
		highlighted: true,
	},
	{
		...ORG_PLAN,
		description: "For creating and managing teams.",
		features: [
			"Unlimited persistent agents",
			"Unlimited temporary agents",
			"Outbound message rules",
			"Unlimited chat history",
			"Org-scoped agents",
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

	const { data: customer, isLoading, error, attach, updateSubscription, openCustomerPortal, refetch } = useCustomer();
	const [pendingPlanId, setPendingPlanId] = useState<string | null>(null);
	const [openingPortal, setOpeningPortal] = useState(false);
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

	if (billingUnavailable) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Billing unavailable</AlertTitle>
				<AlertDescription>
					Billing details are unavailable. Your plan and limits could not be checked.
				</AlertDescription>
			</Alert>
		);
	}

	if (isLoading || !customer) return <BillingSkeleton />;

	const planName = billingPlanName(currentPlanId, subscription?.plan?.name);

	return (
		<div className="grid min-w-0 gap-6">
			<BillingSubscriptionCard
				scope={scope}
				planName={planName}
				billingStatus={billingStatus}
				purchasedSeats={purchasedSeats}
			>
				{canManage && currentPlanId !== BILLING_PLAN_IDS.free && (
					<CardFooter>
						<Button
							variant="outline"
							onClick={handleManageBilling}
							disabled={openingPortal}
							aria-busy={openingPortal}
						>
							{openingPortal ? <Spinner aria-hidden="true" /> : <CreditCardIcon />}
							Manage billing
						</Button>
					</CardFooter>
				)}
				{!canManage && (
					<CardFooter>
						<p className="text-sm text-muted-foreground">Only owners and admins can change this plan.</p>
					</CardFooter>
				)}
			</BillingSubscriptionCard>
			{canManage && (
				<section aria-label="Plans" className="grid min-w-0 gap-6">
					<h2 className="text-base font-medium">Plans</h2>
					<div className={scope.type === "organization" ? "grid gap-6" : "grid gap-6 lg:grid-cols-3"}>
						{plans.map((plan) => {
							const isCurrent = currentPlanId === plan.id;
							const isTeams = plan.id === ORG_PLAN_ID;
							const seatsChanged = seats !== purchasedSeats;

							return (
								<BillingPlanCard
									key={plan.id}
									plan={plan}
									isCurrent={isCurrent}
									isPending={pendingPlanId === plan.id}
									disabled={
										pendingPlanId !== null ||
										(isTeams ? !validSeats || (isCurrent && !seatsChanged) : isCurrent)
									}
									actionLabel={
										isCurrent ? (isTeams && seatsChanged ? "Update seats" : "Current plan") : "Choose plan"
									}
									onSelect={() => void handleSelectPlan(plan.id)}
								>
									{isTeams && (
										<BillingSeatField
											value={seatCount ?? String(Math.max(minimumSeats, purchasedSeats))}
											minimumSeats={minimumSeats}
											validSeats={validSeats}
											disabled={pendingPlanId !== null}
											onValueChange={setSeatCount}
										/>
									)}
								</BillingPlanCard>
							);
						})}
					</div>
				</section>
			)}
		</div>
	);
}

export function BillingSkeleton() {
	return (
		<Card aria-busy="true" aria-label="Loading billing">
			<CardHeader>
				<Skeleton className="h-5 w-32" />
				<Skeleton className="h-4 w-48" />
			</CardHeader>
		</Card>
	);
}

function BillingSubscriptionCard({
	scope,
	planName,
	billingStatus,
	purchasedSeats,
	children,
}: {
	scope: Scope;
	planName: string | null;
	billingStatus: ReturnType<typeof useBillingStatus>;
	purchasedSeats: number;
	children: ReactNode;
}) {
	const members = billingStatus.data?.organizationMembers;

	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h2>{planName} plan</h2>
				</CardTitle>
				<CardDescription>
					<BillingUsageSummary billingStatus={billingStatus} />
				</CardDescription>
				{scope.type === "organization" && (
					<CardAction>
						<Badge variant="secondary">{scope.role}</Badge>
					</CardAction>
				)}
			</CardHeader>
			{scope.type === "organization" && (
				<CardContent className="grid gap-1">
					<p>
						{scope.name} · @{scope.slug}
					</p>
					{members != null && (
						<p className="text-sm text-muted-foreground">
							{members} {members === 1 ? "member" : "members"} · {purchasedSeats} purchased seats
						</p>
					)}
				</CardContent>
			)}
			{children}
		</Card>
	);
}

function BillingUsageSummary({ billingStatus }: { billingStatus: ReturnType<typeof useBillingStatus> }) {
	return (
		<div className="flex flex-wrap items-center gap-2">
			<p>{describePersistentAgentUsage(billingStatus)}</p>
			{(billingStatus.isError || billingStatus.data?.available === false) && (
				<Button
					variant="outline"
					size="sm"
					disabled={billingStatus.isFetching}
					aria-busy={billingStatus.isFetching}
					onClick={() => void billingStatus.refetch()}
				>
					{billingStatus.isFetching && <Spinner aria-hidden="true" />}
					Refresh usage
				</Button>
			)}
		</div>
	);
}

function BillingPlanCard({
	plan,
	isCurrent,
	isPending,
	disabled,
	actionLabel,
	onSelect,
	children,
}: {
	plan: (typeof PERSONAL_PLANS)[number] | typeof ORG_PLAN;
	isCurrent: boolean;
	isPending: boolean;
	disabled: boolean;
	actionLabel: string;
	onSelect: () => void;
	children: ReactNode;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>
					<h3>{plan.name}</h3>
				</CardTitle>
				<CardDescription className="col-span-full lg:min-h-10">{plan.description}</CardDescription>
				{isCurrent && (
					<CardAction className="row-span-1">
						<Badge variant="secondary">Current</Badge>
					</CardAction>
				)}
			</CardHeader>
			<CardContent className="flex flex-1 flex-col gap-4">
				<p className="flex flex-wrap items-baseline gap-1">
					<span className="text-2xl font-semibold">${plan.monthlyPrice}</span>
					<span className="text-sm text-muted-foreground">{plan.id === ORG_PLAN_ID ? "/seat/mo" : "/mo"}</span>
				</p>
				<ul className="grid gap-2 text-sm">
					{plan.features.map((feature) => (
						<li key={feature} className="flex items-start gap-2">
							<CheckIcon aria-hidden="true" className="size-4 shrink-0" />
							{feature}
						</li>
					))}
				</ul>
				{children}
			</CardContent>
			<CardFooter>
				<Button
					className="w-full"
					variant={"highlighted" in plan && plan.highlighted ? "default" : "outline"}
					disabled={disabled}
					aria-busy={isPending}
					onClick={onSelect}
				>
					{isPending && <Spinner aria-hidden="true" />}
					{actionLabel}
				</Button>
			</CardFooter>
		</Card>
	);
}

function BillingSeatField({
	value,
	minimumSeats,
	validSeats,
	disabled,
	onValueChange,
}: {
	value: string;
	minimumSeats: number;
	validSeats: boolean;
	disabled: boolean;
	onValueChange: (value: string) => void;
}) {
	const id = useId();

	return (
		<Field data-invalid={!validSeats}>
			<FieldLabel htmlFor={id}>Seats</FieldLabel>
			<Input
				id={id}
				type="number"
				min={minimumSeats}
				step={1}
				value={value}
				onChange={(event) => onValueChange(event.target.value)}
				aria-invalid={!validSeats}
				aria-describedby={`${id}-description`}
				disabled={disabled}
			/>
			<FieldDescription id={`${id}-description`}>
				{validSeats
					? `$${Number(value) * BILLING_PLANS.org.monthlyPrice}/month for ${value} seats. Min ${BILLING_PLANS.org.minimumSeats} seats.`
					: `Enter a whole number of at least ${minimumSeats} seats.`}
			</FieldDescription>
		</Field>
	);
}

function describePersistentAgentUsage({ data: status, isError }: ReturnType<typeof useBillingStatus>) {
	if (isError) return "Usage unavailable";

	if (!status) return "Loading usage…";

	const used = `${status.persistentAgents.used} persistent ${status.persistentAgents.used === 1 ? "agent" : "agents"}`;

	if (!status.available) return `${used} · Allowance unavailable`;

	if (status.persistentAgents.unlimited) return `${used} · Unlimited included`;

	if (status.persistentAgents.limit === null) return `${used} · Allowance unavailable`;

	return `${status.persistentAgents.used} of ${status.persistentAgents.limit} persistent agents`;
}

function primarySubscription(customer: ReturnType<typeof useCustomer>["data"]) {
	if (!customer) return null;

	return customer.subscriptions.find((sub) => !sub.addOn) ?? customer.subscriptions[0];
}

function billingPlanName(planId: string | null, providerName: string | undefined) {
	return Object.values(BILLING_PLANS).find((plan) => plan.id === planId)?.name ?? providerName ?? planId;
}
