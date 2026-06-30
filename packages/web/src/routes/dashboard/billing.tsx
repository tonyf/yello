import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useCustomer } from "autumn-js/react";
import { CheckIcon, CreditCardIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { queryKeys, useBillingSummary } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});

/** Plan metadata for the pricing grid. `id` must match the plan ids in the
 *  server's `autumn.config.ts` so `attach({ planId })` resolves. */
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

function BillingPage() {
	// Display data comes from our own summary route, which any authenticated human
	// can read. Autumn's useCustomer() is reserved for owner/admin *mutations*
	// (attach / portal); its read is gated to managers server-side, so we never
	// drive the UI off it.
	const { data: summary, isLoading, error } = useBillingSummary();
	const { attach, openCustomerPortal, refetch } = useCustomer();
	const { data: activeOrg } = authClient.useActiveOrganization();
	const { data: session } = authClient.useSession();
	const queryClient = useQueryClient();

	const [pendingPlanId, setPendingPlanId] = useState<string | null>(null);
	const [openingPortal, setOpeningPortal] = useState(false);

	const currentMember = activeOrg?.members?.find(
		(m: { userId: string; role: string }) => m.userId === session?.user.id,
	);
	// Better Auth stores a member's role(s) as a comma-separated string (e.g.
	// "member,admin"), so split before matching — mirrors the server-side billing
	// gate, which would otherwise allow a mutation the UI disables here.
	const isAdmin = !!currentMember?.role
		?.split(",")
		.some((role: string) => role.trim() === "owner" || role.trim() === "admin");

	// Billing not configured for this environment ⇒ everything is unlimited. Also
	// treat a fetch error or an unavailable summary (Autumn outage) as unavailable,
	// rather than rendering the account's plan/entitlements from a failed read.
	const billingUnavailable = !!error || summary?.enabled === false || summary?.available === false;
	// A brand-new account is auto-enabled onto Free.
	const currentPlanId = summary ? (summary.plan?.id ?? "free") : null;
	const agentBalance = summary?.agents;
	const webhooksEnabled = !!summary?.webhooks;

	async function handleSelectPlan(planId: string) {
		setPendingPlanId(planId);
		try {
			// attach() redirects to Stripe checkout when payment is required, and
			// otherwise applies the change in place.
			await attach({ planId });
			await refetch();
			await queryClient.invalidateQueries({ queryKey: queryKeys.billing.summary() });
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
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
				<p className="text-sm text-muted-foreground">Manage your plan and usage</p>
			</div>

			{billingUnavailable ? (
				<Card>
					<CardHeader>
						<CardTitle>Billing unavailable</CardTitle>
						<CardDescription>
							Billing isn't configured for this environment yet. All plan limits are currently unlimited.
						</CardDescription>
					</CardHeader>
				</Card>
			) : (
				<div className="grid gap-6">
					{/* Current plan + usage */}
					<Card>
						<CardHeader>
							<div className="flex items-center justify-between gap-4">
								<div className="space-y-1.5">
									<CardTitle>Current plan</CardTitle>
									<CardDescription>Your plan and live agent usage</CardDescription>
								</div>
								{isAdmin && currentPlanId !== "free" && (
									<Button variant="outline" size="sm" onClick={handleManageBilling} disabled={openingPortal}>
										{openingPortal ? <LoaderIcon className="animate-spin" /> : <CreditCardIcon />}
										Manage billing
									</Button>
								)}
							</div>
						</CardHeader>
						<CardContent>
							{isLoading || !summary ? (
								<div className="flex items-center justify-center py-6">
									<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
								</div>
							) : (
								<div className="flex flex-wrap items-center gap-x-8 gap-y-4">
									<div>
										<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Plan</p>
										<p className="text-lg font-semibold capitalize">{currentPlanId}</p>
									</div>
									<div>
										<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
											Agents
										</p>
										<p className="text-lg font-semibold">
											{agentBalance
												? agentBalance.unlimited
													? `${agentBalance.used} / ∞`
													: `${agentBalance.used} / ${agentBalance.granted}`
												: "—"}
										</p>
									</div>
									<div>
										<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
											Webhooks
										</p>
										<Badge variant={webhooksEnabled ? "default" : "secondary"}>
											{webhooksEnabled ? "Enabled" : "Off"}
										</Badge>
									</div>
								</div>
							)}
						</CardContent>
					</Card>

					{/* Pricing grid */}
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
											disabled={isCurrent || isPending || !isAdmin}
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

					{!isAdmin && (
						<p className="text-sm text-muted-foreground">Only account owners and admins can change the plan.</p>
					)}
				</div>
			)}
		</div>
	);
}
