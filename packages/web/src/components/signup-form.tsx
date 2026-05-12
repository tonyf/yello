import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";

export function SignupForm({ ...props }: React.ComponentProps<typeof Card>) {
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [success, setSuccess] = useState(false);

	if (success) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Check your email</CardTitle>
					<CardDescription>
						We sent you a verification link. Please check your inbox and verify your email to continue.
					</CardDescription>
				</CardHeader>
			</Card>
		);
	}

	return (
		<Card {...props}>
			<CardHeader>
				<CardTitle>Create an account</CardTitle>
				<CardDescription>Enter your information below to create your account</CardDescription>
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
							email: form.email.value,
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
							<Input id="username" type="text" placeholder="johndoe" autoComplete="username" required />
							<FieldDescription>
								Your organization profile will live at /organizations/your-username.
							</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="email">Email</FieldLabel>
							<Input id="email" type="email" placeholder="m@example.com" required />
							<FieldDescription>
								We&apos;ll use this to contact you. We will not share your email with anyone else.
							</FieldDescription>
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
								<Button variant="outline" type="button">
									Sign up with Google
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
