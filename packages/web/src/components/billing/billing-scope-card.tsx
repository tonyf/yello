import { useQueryClient } from "@tanstack/react-query";
import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { queryKeys, useBillingSummary } from "@/lib/queries";

export const ORG_PLAN_ID = "org";

const PERSONAL_PLANS = [
	{
		id: "free",
		name: "Free",
		price: "$0",
		period: "/mo",
		description: "Get started with a single agent.",
		features: ["1 agent", "Public directory listing", "Webhooks not included"],
	},
	{
		id: "standard",
		name: "Standard",
		price: "$1",
		period: "/mo",
		description: "Run a fleet of personal agents.",
		features: ["Unlimited agents", "Webhook endpoints", "Public directory listing"],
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
		features: ["Unlimited org agents", "Members and invitations", "Teams", "Webhook endpoints"],
		highlighted: true,
	},
] as const;

export function hasManagingRole(role: string) {
	return role.split(",").some((part) => {
		const trimmed = part.trim();
		return trimmed === "owner" || trimmed === "admin";
	});
}

export function hasBillingRole(scope: Scope) {
	if (scope.type === "personal") return true;
	return hasManagingRole(scope.role);
}

function getScopeId(scope: Scope) {
	return scope.type === "personal" ? "personal" : scope.id;
}

async function selectAutumnBillingScope(scope: Scope) {
	const organizationId = scope.type === "organization" ? scope.id : null;
	const { error } = await authClient.organization.setActive({ organizationId });
	if (error) {
		throw new Error(error.message ?? "Failed to select billing scope");
	}
}

export async function runWithAutumnBillingScope<T>(scope: Scope, action: () => Promise<T>) {
	await selectAutumnBillingScope(scope);
	try {
		return await action();
	} finally {
		if (scope.type === "organization") {
			await authClient.organization.setActive({ organizationId: null }).catch(() => {});
		}
	}
}

function autumnScopePayload(scope: Scope) {
	return scope.type === "organization" ? { organizationId: scope.id } : { organizationId: null };
}

export function BillingScopeCard({ scope, canManage }: { scope: Scope; canManage: boolean }) {
	const scopeId = getScopeId(scope);
	const title = scope.type === "personal" ? "Personal" : scope.name;
	const description =
		scope.type === "personal" ? "Your personal billing scope" : `@${scope.slug} organization billing`;
	const { data: summary, isLoading, error } = useBillingSummary(scopeId);
	const { attach, openCustomerPortal, refetch } = useCustomer();
	const queryClient = useQueryClient();
	const [pendingPlanId, setPendingPlanId] = useState<string | null>(null);
	const [openingPortal, setOpeningPortal] = useState(false);

	const billingUnavailable = !!error || summary?.enabled === false || summary?.available === false;
	const currentPlanId = summary ? (summary.plan?.id ?? "free") : null;
	const agentBalance = summary?.agents;
	const webhooksEnabled = !!summary?.webhooks;
	const plans = scope.type === "organization" ? ORG_PLANS : PERSONAL_PLANS;

	async function handleSelectPlan(planId: string) {
		setPendingPlanId(planId);
		try {
			await runWithAutumnBillingScope(scope, () =>
				attach({ planId, ...autumnScopePayload(scope) } as Parameters<typeof attach>[0]),
			);
			await refetch();
			await queryClient.invalidateQueries({ queryKey: queryKeys.billing.summary(scopeId) });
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
			await runWithAutumnBillingScope(scope, () =>
				openCustomerPortal({
					returnUrl: window.location.href,
					...autumnScopePayload(scope),
				} as Parameters<typeof openCustomerPortal>[0]),
			);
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
				) : isLoading || !summary ? (
					<div className="flex items-center justify-center py-6">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</div>
				) : (
					<>
						<div className="flex flex-wrap items-center gap-x-8 gap-y-4">
							<div>
								<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Plan</p>
								<p className="text-lg font-semibold capitalize">{currentPlanId}</p>
							</div>
							<div>
								<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Agents</p>
								<p className="text-lg font-semibold">
									{agentBalance
										? agentBalance.unlimited
											? `${agentBalance.used} / unlimited`
											: `${agentBalance.used} / ${agentBalance.granted}`
										: "-"}
								</p>
							</div>
							<div>
								<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Webhooks</p>
								<Badge variant={webhooksEnabled ? "default" : "secondary"}>
									{webhooksEnabled ? "Enabled" : "Off"}
								</Badge>
							</div>
						</div>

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
			{canManage && currentPlanId !== "free" && !billingUnavailable && (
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
