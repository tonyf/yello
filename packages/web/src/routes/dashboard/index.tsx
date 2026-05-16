import { createFileRoute } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

const SERVER = import.meta.env.VITE_SERVER_URL ?? "";

export const Route = createFileRoute("/dashboard/")({
	component: DashboardIndex,
});

function DashboardIndex() {
	const [email, setEmail] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [success, setSuccess] = useState<string | null>(null);
	const [sending, setSending] = useState(false);

	async function handleInvite(e: FormEvent<HTMLFormElement>) {
		e.preventDefault();
		setError(null);
		setSuccess(null);
		setSending(true);

		try {
			const res = await fetch(`${SERVER}/api/signup-invites`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				credentials: "include",
				body: JSON.stringify({ email }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				throw new Error((data as { error?: string }).error ?? "Failed to send invite");
			}
			setSuccess(`Invite sent to ${(data as { email: string }).email}.`);
			setEmail("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Failed to send invite");
		} finally {
			setSending(false);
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
							<Button type="submit" disabled={sending || !email.trim()}>
								{sending ? "Sending..." : "Send invite"}
							</Button>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</div>
	);
}
