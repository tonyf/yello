import { Link } from "@tanstack/react-router";
import { LoaderIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import type { Scope } from "@/components/agents/types";
import { CreateOrganizationDialog } from "@/components/organizations/create-organization-dialog";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { useMeScopes } from "@/lib/queries";

export function OrganizationSettings() {
	const { data: session } = authClient.useSession();
	const scopesQuery = useMeScopes(session?.user.id);
	const { data, isPending, error } = scopesQuery;
	const [createOpen, setCreateOpen] = useState(false);
	const organizations = (data?.scopes ?? []).filter(
		(scope): scope is Extract<Scope, { type: "organization" }> => scope.type === "organization",
	);

	return (
		<Card>
			<CardHeader className="flex-col items-start justify-between gap-4 sm:flex-row">
				<div>
					<CardTitle>Your organizations</CardTitle>
					<CardDescription>Open an organization to manage its members, teams, and billing.</CardDescription>
				</div>
				<CreateOrganizationDialog open={createOpen} onOpenChange={setCreateOpen}>
					<Button size="sm">
						<PlusIcon data-icon="inline-start" />
						Create organization
					</Button>
				</CreateOrganizationDialog>
			</CardHeader>
			<CardContent>
				{isPending ? (
					<div className="flex justify-center py-8" role="status" aria-label="Loading organizations">
						<LoaderIcon className="animate-spin text-muted-foreground" />
					</div>
				) : error ? (
					<Alert variant="destructive">
						<AlertTitle>Organizations could not be loaded</AlertTitle>
						<AlertDescription className="flex flex-col items-start gap-3">
							<span>{error.message}</span>
							<Button variant="outline" onClick={() => void scopesQuery.refetch()}>
								Try again
							</Button>
						</AlertDescription>
					</Alert>
				) : organizations.length === 0 ? (
					<p className="text-sm text-muted-foreground">You do not belong to any organizations yet.</p>
				) : (
					<div className="grid gap-3">
						{organizations.map((organization) => (
							<Link
								className="flex items-center justify-between gap-3 rounded-lg border p-3 transition-colors hover:bg-muted/50"
								key={organization.id}
								params={{ slug: organization.slug }}
								to="/dashboard/settings/organizations/$slug"
							>
								<div className="min-w-0">
									<p className="truncate text-sm font-medium">{organization.name}</p>
									<p className="truncate font-mono text-xs text-muted-foreground">@{organization.slug}</p>
								</div>
								<Badge className="capitalize" variant="secondary">
									{organization.role}
								</Badge>
							</Link>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
}
