import { createFileRoute, Link } from "@tanstack/react-router";
import { LoaderIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import type { Scope } from "@/components/agents/types";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/organizations/")({ component: OrganizationsPage });

function OrganizationsPage() {
	const { data: session, isPending: sessionPending } = authClient.useSession();
	const { data, isPending: scopesPending, error } = useMeScopes(session?.user.id);
	const isPending = sessionPending || scopesPending;
	const [createOpen, setCreateOpen] = useState(false);
	const organizations = (data?.scopes ?? []).filter(
		(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
	);

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Organizations</h1>
				<p className="text-sm text-muted-foreground">Manage the shared scopes you belong to.</p>
			</div>
			<Card>
				<CardHeader className="flex-row items-start justify-between gap-4">
					<div>
						<CardTitle>Your organizations</CardTitle>
						<CardDescription>Open an organization to manage its members and billing.</CardDescription>
					</div>
					<CreateOrganizationDialog open={createOpen} onOpenChange={setCreateOpen}>
						<Button size="sm">
							<PlusIcon />
							Create organization
						</Button>
					</CreateOrganizationDialog>
				</CardHeader>
				<CardContent>
					{isPending ? (
						<div className="flex justify-center py-8">
							<LoaderIcon className="animate-spin text-muted-foreground" />
						</div>
					) : error ? (
						<p className="text-sm text-destructive">{error.message}</p>
					) : organizations.length === 0 ? (
						<p className="text-sm text-muted-foreground">You do not belong to any organizations yet.</p>
					) : (
						<div className="grid gap-3">
							{organizations.map((organization) => (
								<Link
									key={organization.id}
									to="/dashboard/organizations/$slug"
									params={{ slug: organization.slug }}
									className="flex items-center justify-between gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50"
								>
									<div className="min-w-0">
										<p className="truncate text-sm font-medium">{organization.name}</p>
										<p className="truncate font-mono text-xs text-muted-foreground">@{organization.slug}</p>
									</div>
									<Badge variant="secondary" className="capitalize">
										{organization.role}
									</Badge>
								</Link>
							))}
						</div>
					)}
				</CardContent>
			</Card>
		</div>
	);
}
