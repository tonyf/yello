import { useState } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";

type ResetPasswordFormProps = React.ComponentProps<typeof Card> & {
	token?: string;
	invalid?: boolean;
};

export function ResetPasswordForm({ token, invalid, ...props }: ResetPasswordFormProps) {
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [success, setSuccess] = useState(false);

	if (invalid || !token) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Invalid reset link</CardTitle>
					<CardDescription>
						This reset link is invalid or has expired. You can request a new one from the sign-in page.
					</CardDescription>
				</CardHeader>
				<CardFooter>
					<Button asChild variant="outline">
						<a href="/sign-in">Back to sign in</a>
					</Button>
				</CardFooter>
			</Card>
		);
	}

	if (success) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Password reset</CardTitle>
					<CardDescription>
						Your password has been reset. You can now sign in with your new password.
					</CardDescription>
				</CardHeader>
				<CardFooter>
					<Button asChild>
						<a href="/sign-in">Sign in</a>
					</Button>
				</CardFooter>
			</Card>
		);
	}

	return (
		<Card {...props}>
			<CardHeader>
				<CardTitle>Choose a new password</CardTitle>
				<CardDescription>Enter a new password for your account below.</CardDescription>
			</CardHeader>
			<CardContent>
				<form
					onSubmit={async (e) => {
						e.preventDefault();
						setError(null);

						const form = e.currentTarget;
						const newPassword = z.string().parse(new FormData(form).get("new-password"));
						const confirmPassword = z.string().parse(new FormData(form).get("confirm-password"));

						if (newPassword !== confirmPassword) {
							setError("Passwords do not match");

							return;
						}

						setLoading(true);

						const { error } = await authClient.resetPassword({
							newPassword,
							token,
						});

						setLoading(false);

						if (error) {
							setError(error.message ?? "Failed to reset password. The link may have expired.");

							return;
						}

						setSuccess(true);
					}}
				>
					<FieldGroup>
						{error && (
							<div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
								{error}
							</div>
						)}
						<Field>
							<FieldLabel htmlFor="new-password">New Password</FieldLabel>
							<Input
								id="new-password"
								name="new-password"
								type="password"
								autoComplete="new-password"
								minLength={8}
								required
							/>
							<FieldDescription>Must be at least 8 characters long.</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="confirm-password">Confirm Password</FieldLabel>
							<Input
								id="confirm-password"
								name="confirm-password"
								type="password"
								autoComplete="new-password"
								required
							/>
						</Field>
						<Field>
							<Button type="submit" disabled={loading}>
								{loading ? "Resetting password..." : "Reset password"}
							</Button>
						</Field>
					</FieldGroup>
				</form>
			</CardContent>
		</Card>
	);
}
