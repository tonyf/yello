import { createFileRoute } from "@tanstack/react-router";
import { LoaderIcon } from "lucide-react";
import type { Scope } from "@/components/agents/types";
import { BillingScopeCard, hasBillingRole } from "@/components/billing/billing-scope-card";
import { Card, CardContent } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/billing")({
	component: BillingPage,
});

export function BillingPage() {
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const { data: scopesData, isPending: scopesPending } = useMeScopes(session?.user.id);
	const isPending = sessionPending || scopesPending;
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
