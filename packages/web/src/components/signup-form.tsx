import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/api-client";
import { authClient, invalidateSessionQuery } from "@/lib/auth-client";

const SIGNUP_INVITE_REQUIRED = !["0", "false", "no", "off"].includes(
	String(import.meta.env.VITE_SIGNUP_INVITE_REQUIRED ?? "true")
		.trim()
		.toLowerCase(),
);

type SignupFormProps = React.ComponentProps<typeof Card> & {
	inviteToken?: string;
};

type SignupInviteVerifyClient = {
	$get: (input: { query: { token: string } }) => Promise<Response>;
};

// This route is exported through a broad Hono type, so its runtime client path is typed locally until ApiType includes it.
const signupInviteVerifyApi = (api as unknown as { "signup-invites": { verify: SignupInviteVerifyClient } })[
	"signup-invites"
].verify;

export function SignupForm({ inviteToken, ...props }: SignupFormProps) {
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [success, setSuccess] = useState(false);
	const [inviteEmail, setInviteEmail] = useState("");
	const [inviteLoading, setInviteLoading] = useState(SIGNUP_INVITE_REQUIRED);
	const [usernamePreview, setUsernamePreview] = useState("");

	useEffect(() => {
		const token = inviteToken?.trim();
		setError(null);
		setInviteEmail("");

		if (!token) {
			setInviteLoading(false);
			setError(SIGNUP_INVITE_REQUIRED ? "You need an invite link to create a Yello account." : null);
			return;
		}

		let cancelled = false;
		setInviteLoading(true);

		signupInviteVerifyApi
			.$get({ query: { token } })
			.then(async (res) => {
				const data = await res.json().catch(() => ({}));
				if (!res.ok) {
					throw new Error((data as { error?: string }).error ?? "Invite link is invalid or expired");
				}
				return data as { email: string };
			})
			.then((data) => {
				if (!cancelled) {
					setInviteEmail(data.email);
				}
			})
			.catch((err) => {
				if (!cancelled) {
					setError(
						SIGNUP_INVITE_REQUIRED
							? err instanceof Error
								? err.message
								: "Invite link is invalid or expired"
							: null,
					);
				}
			})
			.finally(() => {
				if (!cancelled) {
					setInviteLoading(false);
				}
			});

		return () => {
			cancelled = true;
		};
	}, [inviteToken]);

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

	if (inviteLoading) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Checking invite</CardTitle>
					<CardDescription>Validating your signup link.</CardDescription>
				</CardHeader>
			</Card>
		);
	}

	if (SIGNUP_INVITE_REQUIRED && !inviteEmail) {
		return (
			<Card {...props}>
				<CardHeader>
					<CardTitle>Invite required</CardTitle>
					<CardDescription>{error ?? "You need an invite link to create a Yello account."}</CardDescription>
				</CardHeader>
				<CardContent>
					<Button asChild variant="outline">
						<a href="/sign-in">Sign in</a>
					</Button>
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

						const signupBody = {
							email: inviteEmail || form.email.value.trim().toLowerCase(),
							password,
							name: form.fullname.value,
							username,
							inviteToken: inviteToken?.trim() ?? "",
						} as Parameters<typeof authClient.signUp.email>[0] & { inviteToken: string };

						const { data, error } = await authClient.signUp.email({
							...signupBody,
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
							{inviteEmail ? (
								<Input id="email" type="email" value={inviteEmail} readOnly required />
							) : (
								<Input id="email" type="email" placeholder="you@example.com" autoComplete="email" required />
							)}
							{inviteEmail && (
								<FieldDescription>This invite can only be used with this email address.</FieldDescription>
							)}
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
