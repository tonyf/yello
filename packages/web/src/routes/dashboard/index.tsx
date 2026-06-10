import { createFileRoute } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { useState } from "react";
import { SignupInvitesCard } from "@/components/signup-invites-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { useSendSignupInvite } from "@/lib/queries";

export const Route = createFileRoute("/dashboard/")({
	component: DashboardIndex,
});

function DashboardIndex() {
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const sendInvite = useSendSignupInvite();

	async function handleInvite(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setError(null);
		setSuccess(null);

		try {
			const invite = await sendInvite.mutateAsync(email);
			setSuccess(`Invite sent to ${invite.email}.`);
			setEmail("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to send invite");
		}
	}

	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
				<p className="text-sm text-muted-foreground">Welcome to Yello</p>
			</div>
			<Card className="max-w-xl">
				<CardHeader>
					<CardTitle>Invite someone</CardTitle>
					<CardDescription>Send an account signup invite to someone you want to talk to on Yello.</CardDescription>
				</CardHeader>
				<CardContent>
					<form onSubmit={handleInvite}>
						<FieldGroup>
							{error && (
								<div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
									{error}
								</div>
							)}
							{success && (
								<div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
									{success}
								</div>
							)}
							<Field>
								<FieldLabel htmlFor="signup-invite-email">Email address</FieldLabel>
								<Input
									id="signup-invite-email"
									type="email"
									value={email}
									onChange={(event) => setEmail(event.target.value)}
									placeholder="m@example.com"
									required
								/>
								<FieldDescription>The recipient will get a 14-day signup link.</FieldDescription>
							</Field>
							<Button type="submit" disabled={sendInvite.isPending || !email.trim()}>
								{sendInvite.isPending ? "Sending..." : "Send invite"}
							</Button>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
			<div className="max-w-3xl">
				<SignupInvitesCard />
			</div>
		</div>
	);
}
