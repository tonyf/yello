import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { ArrowRight, Building2, Loader2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth-client";

export const Route = createFileRoute("/onboarding")({
	beforeLoad: async () => {
		const session = await authClient.getSession();
		if (!session.data) {
			throw redirect({ to: "/login" });
		}

		const { data: organizations } = await authClient.organization.list();
		if (organizations && organizations.length > 0) {
			throw redirect({ to: "/dashboard" });
		}

		return { user: session.data.user };
	},
	component: OnboardingPage,
});

function OnboardingPage() {
	const { user } = Route.useRouteContext();
	const router = useRouter();
	const [orgName, setOrgName] = useState("");
	const [orgSlug, setOrgSlug] = useState("");
	const [creating, setCreating] = useState(false);

	function handleNameChange(value: string) {
		setOrgName(value);
		setOrgSlug(
			value
				.toLowerCase()
				.replace(/[^a-z0-9\s-]/g, "")
				.replace(/\s+/g, "-"),
		);
	}

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		if (!orgName.trim() || !orgSlug.trim()) return;

		setCreating(true);
		const { data, error } = await authClient.organization.create({
			name: orgName.trim(),
			slug: orgSlug.trim().toLowerCase().replace(/\s+/g, "-"),
		});
		setCreating(false);

		if (error) {
			toast.error(error.message ?? "Failed to create organization");
			return;
		}

		if (data) {
			await authClient.organization.setActive({
				organizationId: data.id,
			});
		}

		toast.success("Organization created!");
		router.navigate({ to: "/dashboard" });
	}

	const firstName = user.name?.split(" ")[0] ?? "there";

	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-4">
			<div className="w-full max-w-md space-y-8">
				<div className="space-y-2 text-center">
					<div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary/10">
						<Building2 className="size-6 text-primary" />
					</div>
					<h1 className="text-2xl font-semibold tracking-tight">Welcome, {firstName}!</h1>
					<p className="text-sm text-muted-foreground">
						Create your first organization to get started. Organizations let you manage projects and collaborate
						with your team.
					</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle>Create your organization</CardTitle>
						<CardDescription>You can always create more organizations later.</CardDescription>
					</CardHeader>
					<CardContent>
						<form onSubmit={handleCreate} className="grid gap-4">
							<div className="grid gap-2">
								<Label htmlFor="org-name">Organization name</Label>
								<Input
									id="org-name"
									placeholder="Acme Inc"
									value={orgName}
									onChange={(e) => handleNameChange(e.target.value)}
									autoFocus
								/>
							</div>
							<div className="grid gap-2">
								<Label htmlFor="org-slug">URL slug</Label>
								<Input
									id="org-slug"
									placeholder="acme-inc"
									value={orgSlug}
									onChange={(e) => setOrgSlug(e.target.value)}
								/>
								<p className="text-xs text-muted-foreground">Only lowercase letters, numbers, and hyphens.</p>
							</div>
							<Button
								type="submit"
								className="mt-2 w-full"
								disabled={creating || !orgName.trim() || !orgSlug.trim()}
							>
								{creating ? (
									<Loader2 className="animate-spin" />
								) : (
									<>
										Continue
										<ArrowRight />
									</>
								)}
							</Button>
						</form>
					</CardContent>
				</Card>
			</div>
		</div>
	);
}
