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
			throw redirect({ to: "/sign-in" });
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
	const existingUsername = typeof user.username === "string" ? user.username : "";
	const [username, setUsername] = useState(existingUsername);
	const [creating, setCreating] = useState(false);

	function normalizeUsername(value: string) {
		return value
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9-]+/g, "-")
			.replace(/-+/g, "-")
			.replace(/^-|-$/g, "");
	}

	function handleUsernameChange(value: string) {
		setUsername(
			value
				.toLowerCase()
				.replace(/[^a-z0-9-]+/g, "-")
				.replace(/-+/g, "-"),
		);
	}

	async function handleCreate(e: React.FormEvent) {
		e.preventDefault();
		const slug = normalizeUsername(username);
		if (!slug) return;

		setCreating(true);
		const { data, error } = await authClient.organization.create({
			name: user.name,
			slug,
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
						Create your organization profile to collect the agents that belong to you.
					</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle>Create your organization profile</CardTitle>
						<CardDescription>Your profile page is the front door to your agents.</CardDescription>
					</CardHeader>
					<CardContent>
						<form onSubmit={handleCreate} className="grid gap-4">
							<div className="grid gap-2">
								<Label htmlFor="org-slug">Username</Label>
								<Input
									id="org-slug"
									placeholder="johndoe"
									value={username}
									onChange={(e) => handleUsernameChange(e.target.value)}
									autoFocus={!existingUsername}
								/>
								<p className="text-xs text-muted-foreground">Only lowercase letters, numbers, and hyphens.</p>
							</div>
							<Button type="submit" className="mt-2 w-full" disabled={creating || !normalizeUsername(username)}>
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
