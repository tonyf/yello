import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon, LoaderIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useOwnedAgents } from "@/lib/queries";

export const ORG_PLAN_ID = "org";
const BILLING_FEATURES = { agents: "agents" } as const;

const PERSONAL_PLANS = [
	{
		id: "free",
		name: "Free",
		price: "$0",
		period: "/mo",
		description: "Get started with a single agent.",
		features: ["1 agent", "Visibility to connections"],
	},
	{
		id: "standard",
		name: "Standard",
		price: "$1",
		period: "/mo",
		description: "Run a fleet of personal agents.",
		features: ["Unlimited agents", "Visibility to connections"],
		highlighted: true,
	},
] as const;

const ORG_PLANS = [
	{
		id: ORG_PLAN_ID,
		name: "Org",
		price: "$99",
		period: "/mo",
		description: "Activate organization-owned agents, members, and teams.",
		features: ["Unlimited org agents", "Members and invitations", "Teams"],
		highlighted: true,
	},
] as const;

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
	const [ready, setReady] = useState(false);
	const isActive = session?.session.activeOrganizationId === organizationId;

	useEffect(() => {
		if (!enabled || isPending) return;
		if (isActive) {
			setReady(true);
			return;
		}
		let cancelled = false;
		void authClient.organization
			.setActive({ organizationId })
			.then(() => refetch())
			.finally(() => {
				if (!cancelled) setReady(true);
			});
		return () => {
			cancelled = true;
		};
	}, [enabled, isPending, isActive, organizationId, refetch]);

	return ready;
}

/**
 * Billing for the session's active scope. The Autumn Better Auth plugin
 * resolves the customer from the session (active organization, else the
 * personal user), so this card never passes a scope to the billing calls —
 * switching scope means switching the active organization first.
 */
export function BillingCard({ scope, canManage }: { scope: Scope; canManage: boolean }) {
	const { data: session } = authClient.useSession();
	const ownedAgents = useOwnedAgents(session?.user.id, { enabled: scope.type === "personal" });
	const persistentProfiles = ownedAgents.data?.filter(
		(agent) => agent.kind === "persistent" && !agent.organizationId,
	).length;
	const title = scope.type === "personal" ? "Personal" : scope.name;
	const description =
		scope.type === "personal" ? "Your personal billing scope" : `@${scope.slug} organization billing`;
	const { data: customer, isLoading, error, attach, openCustomerPortal, refetch } = useCustomer();
	const [pendingPlanId, setPendingPlanId] = useState<string | null>(null);
	const [openingPortal, setOpeningPortal] = useState(false);

	// Plugin errors cover both "billing unconfigured" (dev/self-host) and outages;
	// either way the gates fail open server-side, so show a calm unavailable state.
	const billingUnavailable = !!error;
	const subscription = customer
		? (customer.subscriptions.find((sub) => !sub.addOn) ?? customer.subscriptions[0])
		: null;
	const currentPlanId = customer ? (subscription?.planId ?? "free") : null;
	const agentBalance = customer?.balances?.[BILLING_FEATURES.agents] ?? null;
	const plans = scope.type === "organization" ? ORG_PLANS : PERSONAL_PLANS;

	async function handleSelectPlan(planId: string) {
		setPendingPlanId(planId);
		try {
			await attach({ planId });
			await refetch();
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
			<CardContent className="space-y-6">
				{billingUnavailable ? (
					<p className="text-sm text-muted-foreground">
						Billing is unavailable for this environment. Plan limits are currently unlimited.
					</p>
				) : isLoading || !customer ? (
					<div className="flex items-center justify-center py-6">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</div>
				) : (
					<>
						<div className="flex flex-wrap items-center gap-x-8 gap-y-4">
							<div>
								<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Plan</p>
								<p className="text-lg font-semibold capitalize">{subscription?.plan?.name ?? currentPlanId}</p>
							</div>
							{scope.type === "personal" && (
								<div>
									<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
										Persistent profiles
									</p>
									<p className="text-lg font-semibold">
										{ownedAgents.isError ? "Unavailable" : (persistentProfiles ?? "Loading…")}
									</p>
									<p className="text-xs text-muted-foreground">
										Your personal profiles, including those without a connected runtime.
									</p>
								</div>
							)}
							<div>
								<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
									Plan agent allowance
								</p>
								<p className="text-lg font-semibold">
									{agentBalance ? (agentBalance.unlimited ? "Unlimited" : agentBalance.granted) : "-"}
								</p>
							</div>
						</div>
						<p className="text-sm text-muted-foreground">Plan agent limits are not currently enforced.</p>

						{canManage && (
							<div className={scope.type === "organization" ? "grid gap-4" : "grid gap-4 md:grid-cols-2"}>
								{plans.map((plan) => {
									const isCurrent = currentPlanId === plan.id;
									const isPending = pendingPlanId === plan.id;
									return (
										<Card
											key={plan.id}
											className={"highlighted" in plan && plan.highlighted ? "border-primary" : undefined}
										>
											<CardHeader>
												<div className="flex items-center justify-between">
													<CardTitle>{plan.name}</CardTitle>
													{isCurrent && <Badge>Current</Badge>}
												</div>
												<div className="flex items-baseline gap-1">
													<span className="text-2xl font-semibold">{plan.price}</span>
													<span className="text-sm text-muted-foreground">{plan.period}</span>
												</div>
												<CardDescription>{plan.description}</CardDescription>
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
											</CardContent>
											<CardFooter>
												<Button
													className="w-full"
													variant={"highlighted" in plan && plan.highlighted ? "default" : "outline"}
													disabled={isCurrent || isPending}
													onClick={() => handleSelectPlan(plan.id)}
												>
													{isPending && <LoaderIcon className="animate-spin" />}
													{isCurrent ? "Current plan" : "Choose plan"}
												</Button>
											</CardFooter>
										</Card>
									);
								})}
							</div>
						)}
					</>
				)}
			</CardContent>
			{canManage && !!customer && currentPlanId !== "free" && !billingUnavailable && (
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
