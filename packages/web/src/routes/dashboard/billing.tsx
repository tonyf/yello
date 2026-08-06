import { createFileRoute } from "@tanstack/react-router";
import { useCustomer } from "autumn-js/react";
import { LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { BillingCard, hasBillingRole } from "@/components/billing/billing-scope-card";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});

export function BillingPage() {
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const { data: scopesData, isPending: scopesPending } = useMeScopes(session?.user.id);
	const { refetch } = useCustomer();
	const isPending = sessionPending || scopesPending;
	const orgScopes =
		scopesData?.scopes.filter(
			(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
		) ?? [];

	// Billing follows the session's active organization (the Autumn plugin resolves
	// the customer from it); the selector switches the active scope, not a request
	// parameter. Local state keeps the UI responsive while the session updates.
	const activeOrganizationId = session?.session.activeOrganizationId ?? null;
	const [selectedScopeId, setSelectedScopeId] = useState<string | null>(null);
	const [switching, setSwitching] = useState(false);
	const scopeId = selectedScopeId ?? activeOrganizationId ?? "personal";
	const scope: Scope = orgScopes.find((candidate) => candidate.id === scopeId) ?? { type: "personal" };

	async function handleScopeChange(nextScopeId: string) {
		setSwitching(true);
		try {
			await authClient.organization.setActive({
				organizationId: nextScopeId === "personal" ? null : nextScopeId,
			});
			setSelectedScopeId(nextScopeId);
			await refetch();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : "Failed to switch billing scope");
		} finally {
			setSwitching(false);
		}
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Billing</h1>
				<p className="text-sm text-muted-foreground">Manage the plan and usage for your active scope</p>
			</div>

			{isPending ? (
				<Card>
					<CardContent className="flex items-center justify-center py-10">
						<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
					</CardContent>
				</Card>
			) : (
				<div className="grid gap-6">
					{orgScopes.length > 0 && (
						<div className="flex max-w-xs flex-col gap-2">
							<Label htmlFor="billing-scope">Billing scope</Label>
							<Select value={scopeId} onValueChange={(value) => void handleScopeChange(value)}>
								<SelectTrigger id="billing-scope" disabled={switching}>
									<SelectValue placeholder="Choose scope" />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="personal">Personal</SelectItem>
										{orgScopes.map((organization) => (
											<SelectItem key={organization.id} value={organization.id}>
												{organization.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>
					)}
					{switching ? (
						<Card>
							<CardContent className="flex items-center justify-center py-10">
								<LoaderIcon className="size-5 animate-spin text-muted-foreground" />
							</CardContent>
						</Card>
					) : (
						<BillingCard key={scopeId} scope={scope} canManage={hasBillingRole(scope)} />
					)}
				</div>
			)}
		</div>
	);
}
