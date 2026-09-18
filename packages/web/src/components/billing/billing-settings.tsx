import { useCustomer } from "autumn-js/react";
import { useState } from "react";
import { toast } from "sonner";
import type { Scope } from "@/components/agents/types";
import { BillingCard, BillingSkeleton, hasBillingRole } from "@/components/billing/billing-scope-card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export function BillingSettings() {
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
		<div className="grid min-w-0 gap-6">
			{isPending ? (
				<BillingSkeleton />
			) : (
				<div className="grid min-w-0 gap-6">
					{orgScopes.length > 0 && (
						<Field className="max-w-xs">
							<FieldLabel htmlFor="billing-scope">Billing scope</FieldLabel>
							<Select value={scopeId} onValueChange={(value) => void handleScopeChange(value)}>
								<SelectTrigger
									id="billing-scope"
									aria-describedby="billing-scope-description"
									disabled={switching}
								>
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
							<FieldDescription id="billing-scope-description">
								Changing this also switches your active workspace.
							</FieldDescription>
						</Field>
					)}
					{switching ? (
						<BillingSkeleton />
					) : (
						<BillingCard key={scopeId} scope={scope} canManage={hasBillingRole(scope)} />
					)}
				</div>
			)}
		</div>
	);
}
