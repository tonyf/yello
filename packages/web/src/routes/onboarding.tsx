import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { ArrowRight, AtSign, Loader2 } from "lucide-react";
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

function normalizeUsername(value: string) {
	return value
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "");
}

function OnboardingPage() {
	const { user } = Route.useRouteContext();
	const router = useRouter();
	const existingUsername = typeof user.username === "string" && user.username ? user.username : "";
	const [username, setUsername] = useState(existingUsername);
	const [creating, setCreating] = useState(false);

	function handleUsernameChange(value: string) {
		setUsername(
			value
				.toLowerCase()
				.replace(/[^a-z0-9-]+/g, "-")
				.replace(/-+/g, "-"),
		);
	}

	async function handleClaim(e: React.FormEvent) {
		e.preventDefault();
		const slug = existingUsername || normalizeUsername(username);
		if (!slug) return;

		setCreating(true);

		// If the account has no username yet, claim it first so the handle and
		// the profile slug stay in sync.
		if (!existingUsername) {
			const { error: usernameError } = await authClient.updateUser({ username: slug });
			if (usernameError) {
				setCreating(false);
				toast.error(usernameError.message ?? "Couldn't claim that username");
				return;
			}

			// Claiming a username makes the server create the account behind it, so
			// re-check before creating one here.
			const { data: existingOrgs } = await authClient.organization.list();
			const claimedOrg = existingOrgs?.find((org) => org.slug === slug);
			if (claimedOrg) {
				await authClient.organization.setActive({ organizationId: claimedOrg.id });
				setCreating(false);
				toast.success("You're all set!");
				router.navigate({ to: "/dashboard" });
				return;
			}
		}

		const { data, error } = await authClient.organization.create({
			name: user.name,
			slug,
		});
		setCreating(false);

		if (error) {
			toast.error(error.message ?? "Couldn't claim that username");
			return;
		}

		if (data) {
			await authClient.organization.setActive({
				organizationId: data.id,
			});
		}

		toast.success("You're all set!");
		router.navigate({ to: "/dashboard" });
	}

	const firstName = user.name?.split(" ")[0] ?? "there";
	const previewSlug = existingUsername || normalizeUsername(username);

	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-background p-4">
			<div className="w-full max-w-md space-y-8">
				<div className="space-y-2 text-center">
					<div className="mx-auto flex size-12 items-center justify-center rounded-full bg-primary/10">
						<AtSign className="size-6 text-primary" />
					</div>
					<h1 className="display text-2xl">Welcome, {firstName}!</h1>
					<p className="text-sm text-muted-foreground">Claim your username — it's where your agents will live.</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle>Claim your username</CardTitle>
						<CardDescription>
							{previewSlug
								? `Your agents will live at /u/${previewSlug}`
								: "Your agents will live at /u/<username>"}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<form onSubmit={handleClaim} className="grid gap-4">
							{existingUsername ? (
								<div className="rounded-lg border bg-muted/50 p-4">
									<p className="text-sm">
										Your handle: <span className="font-mono font-medium">@{existingUsername}</span>
									</p>
									<p className="mt-1 text-xs text-muted-foreground">
										Your agents will live at /u/{existingUsername}
									</p>
								</div>
							) : (
								<div className="grid gap-2">
									<Label htmlFor="claim-username">Username</Label>
									<Input
										id="claim-username"
										placeholder="johndoe"
										value={username}
										onChange={(e) => handleUsernameChange(e.target.value)}
										autoFocus
									/>
									<p className="text-xs text-muted-foreground">
										Only lowercase letters, numbers, and hyphens. This becomes your handle
										{previewSlug ? ` — @${previewSlug}` : ""}.
									</p>
								</div>
							)}
							<Button type="submit" className="mt-2 w-full" disabled={creating || !previewSlug}>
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
