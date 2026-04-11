import { createFileRoute } from "@tanstack/react-router";
import {
	CheckIcon,
	CloudIcon,
	CreditCardIcon,
	LoaderIcon,
	MailIcon,
	RefreshCwIcon,
	ServerIcon,
	UsersIcon,
	WalletIcon,
	ZapIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "#/lib/api-client";
import { authClient } from "@/lib/auth-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});

// ---------------------------------------------------------------------------
// Plans
// ---------------------------------------------------------------------------

type PlanId = "payg" | "team" | "enterprise";

const PLANS: {
	id: PlanId;
	name: string;
	icon: typeof CloudIcon;
	tagline: string;
	price: string;
	priceSub?: string;
	features: string[];
	accent: "primary" | "muted-foreground";
}[] = [
	{
		id: "payg",
		name: "Pay-as-you-go",
		icon: CloudIcon,
		tagline: "Serverless compute with streamed datasets — just submit your jobs",
		price: "Usage-based",
		priceSub: "no commitment",
		accent: "primary",
		features: [
			"Serverless compute only",
			"Streamed remote datasets",
			"Auto-scaling infrastructure",
			"Per-second GPU billing",
			"Community support",
			"Basic analytics",
		],
	},
	{
		id: "team",
		name: "Team",
		icon: UsersIcon,
		tagline: "Reserve compute capacity at better rates for predictable workloads",
		price: "$499",
		priceSub: "/mo + usage",
		accent: "primary",
		features: [
			"Everything in Pay-as-you-go",
			"Compute reservations",
			"Up to 40% lower GPU pricing",
			"Priority job scheduling",
			"Team workspace & roles",
			"Standard support (< 4hr SLA)",
			"Advanced analytics & monitoring",
		],
	},
	{
		id: "enterprise",
		name: "Enterprise",
		icon: ServerIcon,
		tagline: "Deploy on your own infrastructure with full control",
		price: "Custom",
		accent: "muted-foreground",
		features: [
			"Everything in Team",
			"On-premises deployments",
			"Bring your own cloud / bare metal",
			"Air-gapped environment support",
			"Dedicated support engineer",
			"Custom SLAs & uptime guarantees",
			"SSO, audit logs & compliance",
		],
	},
];

const CREDIT_PRESETS = [
	{ label: "$10", cents: 1000 },
	{ label: "$25", cents: 2500 },
	{ label: "$50", cents: 5000 },
	{ label: "$100", cents: 10000 },
];

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function BillingPage() {
	const currentPlan: PlanId = "payg";
	const { data: activeOrg } = authClient.useActiveOrganization();

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
				<p className="text-sm text-muted-foreground">
					Manage your credits, subscription, and billing details
				</p>
			</div>

			<div className="grid gap-6">
				{/* Credits section */}
				<div className="grid gap-6 sm:grid-cols-2">
					<CreditBalanceCard />
					<AutoRechargeCard />
				</div>

				<TransactionHistoryCard />

				{/* Plans */}
				<div className="grid gap-6 sm:grid-cols-3">
					{PLANS.map((plan) => {
						const isCurrent = currentPlan === plan.id;
						const Icon = plan.icon;

						return (
							<Card
								key={plan.id}
								className={isCurrent ? "border-primary/30" : ""}
							>
								<CardHeader>
									<div className="flex items-center gap-2">
										<Icon className={`size-5 text-${plan.accent}`} />
										<CardTitle>{plan.name}</CardTitle>
										{isCurrent && (
											<Badge variant="outline" className="ml-auto">
												Current
											</Badge>
										)}
									</div>
									<CardDescription>{plan.tagline}</CardDescription>
									<p className="text-3xl font-bold tracking-tight">
										{plan.price}
										{plan.priceSub && (
											<span className="text-sm font-normal text-muted-foreground">
												{" "}{plan.priceSub}
											</span>
										)}
									</p>
								</CardHeader>
								<CardContent>
									<ul className="grid gap-2.5">
										{plan.features.map((feature) => (
											<li
												key={feature}
												className="flex items-center gap-2 text-sm"
											>
												<CheckIcon className={`size-4 shrink-0 text-${plan.accent}`} />
												{feature}
											</li>
										))}
									</ul>
								</CardContent>
								<CardFooter className="border-t px-6 py-4">
									<PlanAction plan={plan.id} isCurrent={isCurrent} />
								</CardFooter>
							</Card>
						);
					})}
				</div>

				{/* Billing email & payment method */}
				<div className="grid gap-6 sm:grid-cols-2">
					{activeOrg && <BillingEmailCard />}

					<Card>
						<CardHeader>
							<CardTitle>Payment Method</CardTitle>
							<CardDescription>
								No payment method on file
							</CardDescription>
						</CardHeader>
						<CardContent>
							<p className="text-sm text-muted-foreground">
								Add a payment method to enable automatic renewals.
							</p>
						</CardContent>
						<CardFooter className="border-t px-6 py-4">
							<Button variant="outline">Add Payment Method</Button>
						</CardFooter>
					</Card>
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Credit Balance Card
// ---------------------------------------------------------------------------

function CreditBalanceCard() {
	const [balance, setBalance] = useState<{
		balanceCents: number;
		balanceDollars: number;
		lifetimeCreditsCents: number;
		lifetimeDebitsCents: number;
	} | null>(null);
	const [loading, setLoading] = useState(true);

	const fetchBalance = useCallback(async () => {
		try {
			const res = await api.api.billing.credits.$get();
			if (res.ok) {
				setBalance(await res.json());
			}
		} catch {
			// org may not exist yet
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchBalance();
	}, [fetchBalance]);

	return (
		<Card>
			<CardHeader>
				<div className="flex items-center gap-2">
					<WalletIcon className="size-5 text-primary" />
					<CardTitle>Credit Balance</CardTitle>
				</div>
				<CardDescription>
					Credits are used to pay for GPU compute time
				</CardDescription>
			</CardHeader>
			<CardContent>
				{loading ? (
					<div className="flex items-center gap-2 text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						<span className="text-sm">Loading balance...</span>
					</div>
				) : (
					<div className="space-y-3">
						<p className="text-4xl font-bold tracking-tight tabular-nums">
							${balance ? (balance.balanceCents / 100).toFixed(2) : "0.00"}
						</p>
						{balance && (balance.lifetimeCreditsCents > 0 || balance.lifetimeDebitsCents > 0) && (
							<div className="flex gap-4 text-xs text-muted-foreground">
								<span>Lifetime added: ${(balance.lifetimeCreditsCents / 100).toFixed(2)}</span>
								<span>Lifetime spent: ${(balance.lifetimeDebitsCents / 100).toFixed(2)}</span>
							</div>
						)}
					</div>
				)}
			</CardContent>
			<CardFooter className="border-t px-6 py-4">
				<AddCreditsDialog onSuccess={fetchBalance} />
			</CardFooter>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Add Credits Dialog
// ---------------------------------------------------------------------------

function AddCreditsDialog({ onSuccess: _onSuccess }: { onSuccess: () => void }) {
	const [open, setOpen] = useState(false);
	const [selectedCents, setSelectedCents] = useState<number | null>(null);
	const [customAmount, setCustomAmount] = useState("");
	const [loading, setLoading] = useState(false);

	const effectiveCents = selectedCents ?? (customAmount ? Math.round(Number.parseFloat(customAmount) * 100) : 0);
	const isValid = effectiveCents >= 500;

	const handlePurchase = async () => {
		if (!isValid) return;
		setLoading(true);
		try {
			const res = await api.api.billing.credits.purchase.$post({
				json: { amountCents: effectiveCents },
			});
			if (res.ok) {
				const data = await res.json();
				if (data.checkoutUrl) {
					window.location.href = data.checkoutUrl;
				}
			} else {
				const err = await res.json();
				toast.error((err as { error?: string }).error ?? "Failed to create checkout");
			}
		} catch {
			toast.error("Failed to start purchase");
		} finally {
			setLoading(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogTrigger asChild>
				<Button>
					<ZapIcon className="size-4" />
					Add Credits
				</Button>
			</DialogTrigger>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Add Credits</DialogTitle>
					<DialogDescription>
						Purchase compute credits for your organization. Minimum $5.00.
					</DialogDescription>
				</DialogHeader>

				<div className="grid grid-cols-2 gap-2">
					{CREDIT_PRESETS.map((preset) => (
						<Button
							key={preset.cents}
							variant={selectedCents === preset.cents ? "default" : "outline"}
							className="h-12 text-lg font-semibold"
							onClick={() => {
								setSelectedCents(preset.cents);
								setCustomAmount("");
							}}
						>
							{preset.label}
						</Button>
					))}
				</div>

				<div className="relative">
					<div className="absolute inset-y-0 left-3 flex items-center text-muted-foreground text-sm font-medium">
						$
					</div>
					<Input
						type="number"
						min={5}
						step={1}
						placeholder="Custom amount"
						className="pl-7"
						value={customAmount}
						onChange={(e) => {
							setCustomAmount(e.target.value);
							setSelectedCents(null);
						}}
					/>
				</div>

				{effectiveCents > 0 && effectiveCents < 500 && (
					<p className="text-xs text-destructive">Minimum purchase is $5.00</p>
				)}

				<DialogFooter>
					<Button variant="outline" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button onClick={handlePurchase} disabled={!isValid || loading}>
						{loading && <LoaderIcon className="size-4 animate-spin" />}
						{isValid ? `Pay $${(effectiveCents / 100).toFixed(2)}` : "Select an amount"}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

// ---------------------------------------------------------------------------
// Auto-Recharge Card
// ---------------------------------------------------------------------------

function AutoRechargeCard() {
	const [config, setConfig] = useState<{
		enabled: boolean;
		thresholdCents: number;
		rechargeAmountCents: number;
		hasPaymentMethod: boolean;
	} | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);

	const fetchConfig = useCallback(async () => {
		try {
			const res = await api.api.billing.credits["auto-recharge"].$get();
			if (res.ok) {
				setConfig(await res.json());
			}
		} catch {
			// ignore
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchConfig();
	}, [fetchConfig]);

	const handleToggle = async (enabled: boolean) => {
		if (!config) return;
		setSaving(true);
		try {
			const res = await api.api.billing.credits["auto-recharge"].$put({
				json: {
					enabled,
					thresholdCents: config.thresholdCents,
					rechargeAmountCents: config.rechargeAmountCents,
				},
			});
			if (res.ok) {
				const data = await res.json();
				setConfig((prev) => prev && { ...prev, ...data });
				toast.success(enabled ? "Auto-recharge enabled" : "Auto-recharge disabled");
			}
		} catch {
			toast.error("Failed to update auto-recharge");
		} finally {
			setSaving(false);
		}
	};

	const handleSave = async () => {
		if (!config) return;
		setSaving(true);
		try {
			const res = await api.api.billing.credits["auto-recharge"].$put({
				json: {
					enabled: config.enabled,
					thresholdCents: config.thresholdCents,
					rechargeAmountCents: config.rechargeAmountCents,
				},
			});
			if (res.ok) {
				const data = await res.json();
				setConfig((prev) => prev && { ...prev, ...data });
				toast.success("Auto-recharge settings saved");
			}
		} catch {
			toast.error("Failed to save settings");
		} finally {
			setSaving(false);
		}
	};

	const handleSetupPayment = async () => {
		try {
			const res = await api.api.billing.credits["auto-recharge"]["setup-payment"].$post();
			if (res.ok) {
				const data = await res.json();
				if (data.checkoutUrl) {
					window.location.href = data.checkoutUrl;
				}
			} else {
				const err = await res.json();
				toast.error((err as { error?: string }).error ?? "Failed to set up payment method");
			}
		} catch {
			toast.error("Failed to set up payment method");
		}
	};

	return (
		<Card>
			<CardHeader>
				<div className="flex items-center gap-2">
					<RefreshCwIcon className="size-5 text-primary" />
					<CardTitle>Auto-Recharge</CardTitle>
				</div>
				<CardDescription>
					Automatically add credits when your balance gets low
				</CardDescription>
			</CardHeader>
			<CardContent>
				{loading ? (
					<div className="flex items-center gap-2 text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						<span className="text-sm">Loading...</span>
					</div>
				) : config ? (
					<div className="space-y-4">
						<div className="flex items-center justify-between">
							<Label htmlFor="auto-recharge-toggle">
								{config.enabled ? "Enabled" : "Disabled"}
							</Label>
							<Switch
								id="auto-recharge-toggle"
								checked={config.enabled}
								onCheckedChange={handleToggle}
								disabled={saving}
							/>
						</div>

						<div className="grid gap-3">
							<div className="grid gap-1.5">
								<Label htmlFor="threshold" className="text-xs text-muted-foreground">
									When balance drops below
								</Label>
								<div className="relative">
									<span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
									<Input
										id="threshold"
										type="number"
										min={1}
										step={1}
										className="pl-7"
										value={config.thresholdCents / 100}
										onChange={(e) =>
											setConfig((prev) => prev && {
												...prev,
												thresholdCents: Math.round(Number(e.target.value) * 100),
											})
										}
									/>
								</div>
							</div>
							<div className="grid gap-1.5">
								<Label htmlFor="recharge-amount" className="text-xs text-muted-foreground">
									Recharge amount
								</Label>
								<div className="relative">
									<span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">$</span>
									<Input
										id="recharge-amount"
										type="number"
										min={5}
										step={1}
										className="pl-7"
										value={config.rechargeAmountCents / 100}
										onChange={(e) =>
											setConfig((prev) => prev && {
												...prev,
												rechargeAmountCents: Math.round(Number(e.target.value) * 100),
											})
										}
									/>
								</div>
							</div>
						</div>

						{!config.hasPaymentMethod && (
							<Button variant="outline" size="sm" className="w-full" onClick={handleSetupPayment}>
								<CreditCardIcon className="size-4" />
								Add Payment Method
							</Button>
						)}
						{config.hasPaymentMethod && (
							<div className="flex items-center gap-2 text-xs text-muted-foreground">
								<CreditCardIcon className="size-3.5" />
								<span>Payment method on file</span>
								<Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={handleSetupPayment}>
									Change
								</Button>
							</div>
						)}
					</div>
				) : null}
			</CardContent>
			{config && (
				<CardFooter className="border-t px-6 py-4">
					<Button
						variant="outline"
						size="sm"
						onClick={handleSave}
						disabled={saving}
					>
						{saving && <LoaderIcon className="size-4 animate-spin" />}
						Save Settings
					</Button>
				</CardFooter>
			)}
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Transaction History
// ---------------------------------------------------------------------------

type Transaction = {
	id: string;
	type: string;
	amountCents: number;
	balanceAfterCents: number;
	description: string | null;
	createdAt: string;
};

function TransactionHistoryCard() {
	const [transactions, setTransactions] = useState<Transaction[]>([]);
	const [loading, setLoading] = useState(true);
	const [total, setTotal] = useState(0);
	const [page, setPage] = useState(1);
	const pageSize = 10;

	const fetchTransactions = useCallback(async () => {
		setLoading(true);
		try {
			const res = await api.api.billing.credits.transactions.$get({
				query: { page: String(page), pageSize: String(pageSize) },
			});
			if (res.ok) {
				const data = await res.json();
				setTransactions(data.data as Transaction[]);
				setTotal(data.pagination.total);
			}
		} catch {
			// ignore
		} finally {
			setLoading(false);
		}
	}, [page]);

	useEffect(() => {
		fetchTransactions();
	}, [fetchTransactions]);

	const totalPages = Math.ceil(total / pageSize);

	return (
		<Card>
			<CardHeader>
				<CardTitle>Transaction History</CardTitle>
				<CardDescription>
					Recent credit purchases, deductions, and recharges
				</CardDescription>
			</CardHeader>
			<CardContent>
				{loading ? (
					<div className="flex items-center justify-center py-8 text-muted-foreground">
						<LoaderIcon className="size-4 animate-spin" />
						<span className="ml-2 text-sm">Loading transactions...</span>
					</div>
				) : transactions.length === 0 ? (
					<div className="flex flex-col items-center justify-center py-8 text-center">
						<WalletIcon className="size-10 text-muted-foreground/40" />
						<p className="mt-3 text-sm text-muted-foreground">No transactions yet</p>
						<p className="text-xs text-muted-foreground">
							Purchase credits to get started
						</p>
					</div>
				) : (
					<>
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Date</TableHead>
									<TableHead>Type</TableHead>
									<TableHead>Description</TableHead>
									<TableHead className="text-right">Amount</TableHead>
									<TableHead className="text-right">Balance</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{transactions.map((tx) => {
									const isCredit = tx.amountCents > 0;
									return (
										<TableRow key={tx.id}>
											<TableCell className="text-xs text-muted-foreground tabular-nums">
												{new Date(tx.createdAt).toLocaleDateString("en-US", {
													month: "short",
													day: "numeric",
													year: "numeric",
												})}
											</TableCell>
											<TableCell>
												<TransactionBadge type={tx.type} />
											</TableCell>
											<TableCell className="max-w-[200px] truncate text-sm">
												{tx.description ?? "-"}
											</TableCell>
											<TableCell className={`text-right tabular-nums font-medium ${isCredit ? "text-emerald-600 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
												{isCredit ? "+" : ""}${(tx.amountCents / 100).toFixed(2)}
											</TableCell>
											<TableCell className="text-right tabular-nums text-muted-foreground">
												${(tx.balanceAfterCents / 100).toFixed(2)}
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>

						{totalPages > 1 && (
							<div className="flex items-center justify-between pt-4">
								<p className="text-xs text-muted-foreground">
									Page {page} of {totalPages}
								</p>
								<div className="flex gap-2">
									<Button
										variant="outline"
										size="sm"
										disabled={page <= 1}
										onClick={() => setPage((p) => p - 1)}
									>
										Previous
									</Button>
									<Button
										variant="outline"
										size="sm"
										disabled={page >= totalPages}
										onClick={() => setPage((p) => p + 1)}
									>
										Next
									</Button>
								</div>
							</div>
						)}
					</>
				)}
			</CardContent>
		</Card>
	);
}

function TransactionBadge({ type }: { type: string }) {
	const styles: Record<string, { label: string; variant: "default" | "secondary" | "outline" }> = {
		purchase: { label: "Purchase", variant: "default" },
		deduction: { label: "Usage", variant: "secondary" },
		refund: { label: "Refund", variant: "outline" },
		auto_recharge: { label: "Auto-recharge", variant: "default" },
		adjustment: { label: "Adjustment", variant: "outline" },
	};
	const s = styles[type] ?? { label: type, variant: "outline" as const };
	return <Badge variant={s.variant}>{s.label}</Badge>;
}

// ---------------------------------------------------------------------------
// Billing Email Card (unchanged)
// ---------------------------------------------------------------------------

function BillingEmailCard() {
	const [email, setEmail] = useState("");
	const [savedEmail, setSavedEmail] = useState<string | null>(null);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);

	const fetchEmail = useCallback(async () => {
		try {
			const res = await api.api.billing["billing-email"].$get();
			if (res.ok) {
				const data = await res.json();
				setSavedEmail(data.email ?? null);
				setEmail(data.email ?? "");
			}
		} catch {
			// org may not have a stripe customer yet
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		fetchEmail();
	}, [fetchEmail]);

	const handleSave = async () => {
		if (!email.trim()) return;

		setSaving(true);
		try {
			const res = await api.api.billing["billing-email"].$put({
				json: { email: email.trim() },
			});

			if (res.ok) {
				const data = await res.json();
				setSavedEmail(data.email);
				toast.success("Billing email updated");
			} else {
				const err = await res.json();
				toast.error((err as { error?: string }).error ?? "Failed to update billing email");
			}
		} catch {
			toast.error("Failed to update billing email");
		} finally {
			setSaving(false);
		}
	};

	const isDirty = email.trim() !== (savedEmail ?? "");

	return (
		<Card>
			<CardHeader>
				<CardTitle>Billing Email</CardTitle>
				<CardDescription>
					Invoices and payment receipts for this organization will be sent to this address
				</CardDescription>
			</CardHeader>
			<CardContent>
				<div className="grid gap-2">
					<Label htmlFor="billing-email">Email address</Label>
					<Input
						id="billing-email"
						type="email"
						placeholder="billing@company.com"
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						disabled={loading || saving}
					/>
					{savedEmail && !isDirty && (
						<p className="text-xs text-muted-foreground">
							Currently sending to <span className="font-medium text-foreground">{savedEmail}</span>
						</p>
					)}
				</div>
			</CardContent>
			<CardFooter className="border-t px-6 py-4">
				<Button
					onClick={handleSave}
					disabled={loading || saving || !isDirty || !email.trim()}
				>
					{saving && <LoaderIcon className="size-4 animate-spin" />}
					{savedEmail ? "Update Email" : "Set Billing Email"}
				</Button>
			</CardFooter>
		</Card>
	);
}

// ---------------------------------------------------------------------------
// Plan actions
// ---------------------------------------------------------------------------

function PlanAction({ plan, isCurrent }: { plan: PlanId; isCurrent: boolean }) {
	if (isCurrent) {
		return (
			<Button variant="outline" className="w-full" disabled>
				Current Plan
			</Button>
		);
	}

	if (plan === "enterprise") {
		return (
			<Button variant="outline" className="w-full" asChild>
				<a href="mailto:sales@dream3d.com">
					<MailIcon />
					Contact Sales
				</a>
			</Button>
		);
	}

	if (plan === "team") {
		return (
			<Button className="w-full">
				Upgrade to Team
			</Button>
		);
	}

	return (
		<Button variant="outline" className="w-full">
			Get Started
		</Button>
	);
}
