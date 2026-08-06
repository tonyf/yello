import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient, invalidateSessionQuery } from "@/lib/auth-client";

export function SignupForm(props: React.ComponentProps<typeof Card>) {
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [success, setSuccess] = useState(false);
	const [usernamePreview, setUsernamePreview] = useState("");

	if (success) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Check your email</CardTitle>
					<CardDescription>
						If this email is new to Yello, you'll receive a verification link. If you already have an account,
						we've emailed you sign-in instructions instead.
					</CardDescription>
				</CardHeader>
				<CardContent>
					<FieldDescription>
						Already have an account? <a href="/sign-in">Sign in</a>
					</FieldDescription>
				</CardContent>
			</Card>
		);
	}

	return (
		<Card {...props}>
			<CardHeader>
				<CardTitle>Create an account</CardTitle>
				<CardDescription>Enter your information below to create your account.</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					onSubmit={async (e) => {
						e.preventDefault();
						setError(null);

						const form = e.target as HTMLFormElement;
						const password = form.password.value;
						const confirmPassword = form["confirm-password"].value;
						const username = form.username.value
							.trim()
							.toLowerCase()
							.replace(/[^a-z0-9-]+/g, "-")
							.replace(/-+/g, "-")
							.replace(/^-|-$/g, "");

						if (password !== confirmPassword) {
							setError("Passwords do not match");
							return;
						}

						if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(username)) {
							setError("Username must be 3-32 characters and contain only letters, numbers, and hyphens");
							return;
						}

						setLoading(true);

						const { data, error } = await authClient.signUp.email({
							email: form.email.value.trim().toLowerCase(),
							password,
							name: form.fullname.value,
							username,
						});

						setLoading(false);

						if (error) {
							setError(error.message ?? "Failed to create account");
							return;
						}

						if (data) {
							await invalidateSessionQuery();
							setSuccess(true);
						}
					}}
				>
					<FieldGroup>
						{error && (
							<div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
								{error}
							</div>
						)}
						<Field>
							<FieldLabel htmlFor="fullname">Full Name</FieldLabel>
							<Input id="fullname" type="text" placeholder="John Doe" required />
						</Field>
						<Field>
							<FieldLabel htmlFor="username">Username</FieldLabel>
							<Input
								id="username"
								type="text"
								placeholder="johndoe"
								autoComplete="username"
								required
								onChange={(e) =>
									setUsernamePreview(
										e.target.value
											.trim()
											.toLowerCase()
											.replace(/[^a-z0-9-]+/g, "-")
											.replace(/-+/g, "-")
											.replace(/^-|-$/g, ""),
									)
								}
							/>
							<FieldDescription>
								Your agents will live at /u/{usernamePreview || "your-username"}.
							</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="email">Email</FieldLabel>
							<Input id="email" type="email" placeholder="you@example.com" autoComplete="email" required />
						</Field>
						<Field>
							<FieldLabel htmlFor="password">Password</FieldLabel>
							<Input id="password" type="password" required />
							<FieldDescription>Must be at least 8 characters long.</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="confirm-password">Confirm Password</FieldLabel>
							<Input id="confirm-password" type="password" required />
						</Field>
						<FieldGroup>
							<Field>
								<Button type="submit" disabled={loading}>
									{loading ? "Creating account..." : "Create Account"}
								</Button>
								<FieldDescription className="px-6 text-center">
									Already have an account? <a href="/sign-in">Sign in</a>
								</FieldDescription>
							</Field>
						</FieldGroup>
					</FieldGroup>
				</form>
			</CardContent>
		</Card>
	);
}
