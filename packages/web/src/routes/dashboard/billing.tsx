import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { queryKeys, useBillingSummary, useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});

const PLANS = [
	{
		id: "free",
		name: "Free",
		price: "$0",
		period: "/mo",
		description: "Get started with a single agent.",
		features: ["1 agent", "Public directory listing", "Webhooks not included"],
	},
	{
		id: "pro",
		name: "Pro",
		price: "$20",
		period: "/mo",
		description: "For power users running a fleet of agents.",
		features: ["10 agents", "Webhook endpoints", "Public directory listing"],
		highlighted: true,
	},
	{
		id: "team",
		name: "Team",
		price: "$99",
		period: "/mo",
		description: "Unlimited agents for whole teams.",
		features: ["Unlimited agents", "Webhook endpoints", "Public directory listing"],
	},
] as const;

function hasBillingRole(scope: Scope) {
	if (scope.type === "personal") return true;
	return scope.role.split(",").some((role) => {
		const trimmed = role.trim();
		return trimmed === "owner" || trimmed === "admin";
	});
}

export function BillingPage() {
	const { data: scopesData, isPending } = useMeScopes();
	const orgScopes =
		scopesData?.scopes.filter(
			(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
		) ?? [];
	const scopes: Scope[] = [{ type: "personal" }, ...orgScopes];

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
				<p className="text-sm text-muted-foreground">Manage your plan and usage by scope</p>
			</div>

			{isPending ? (
				<Card>
					<CardContent className="flex items-center justify-center py-10">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</CardContent>
				</Card>
			) : (
				<div className="grid gap-6">
					{scopes.map((scope) => (
						<BillingScopeCard
							key={scope.type === "personal" ? "personal" : scope.id}
							scope={scope}
							canManage={hasBillingRole(scope)}
						/>
					))}
				</div>
			)}
		</div>
	);
}

function BillingScopeCard({ scope, canManage }: { scope: Scope; canManage: boolean }) {
	const scopeId = scope.type === "personal" ? "personal" : scope.id;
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

	async function handleSelectPlan(planId: string) {
		setPendingPlanId(planId);
		try {
			await attach({ planId });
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
							<div className="grid gap-4 md:grid-cols-3">
								{PLANS.map((plan) => {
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
