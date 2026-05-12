import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient } from "@/lib/auth-client";
import { cn } from "@/lib/utils";

type LoginFormProps = React.ComponentProps<"div"> & {
	redirectTo?: string;
};

export function LoginForm({ className, redirectTo = "/dashboard", ...props }: LoginFormProps) {
	const [error, setError] = useState<string | null>(null);
	const [errorCode, setErrorCode] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [resendStatus, setResendStatus] = useState<"idle" | "sending" | "sent">("idle");
	const [lastEmail, setLastEmail] = useState("");
	const router = useRouter();

	const handleResendVerification = async () => {
		if (!lastEmail || resendStatus === "sending") return;
		setResendStatus("sending");
		const { error } = await authClient.sendVerificationEmail({
			email: lastEmail,
		});
		setResendStatus(error ? "idle" : "sent");
	};

	return (
		<div className={cn("flex flex-col gap-6", className)} {...props}>
			<Card>
				<CardHeader>
					<CardTitle>Login to your account</CardTitle>
					<CardDescription>Enter your email below to login to your account</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						onSubmit={async (e) => {
							e.preventDefault();
							setError(null);
							setErrorCode(null);
							setResendStatus("idle");
							setLoading(true);

							const form = e.target as HTMLFormElement;
							const email = form.email.value;
							setLastEmail(email);

							const { data, error } = await authClient.signIn.email({
								email,
								password: form.password.value,
							});

							setLoading(false);

							if (error) {
								setError(error.message ?? "Failed to sign in");
								setErrorCode(error.code ?? null);
								return;
							}

							if (data) {
								router.navigate({ href: redirectTo });
							}
						}}
					>
						<FieldGroup>
							{error && (
								<div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
									<p>{error}</p>
									{errorCode === "EMAIL_NOT_VERIFIED" && (
										<button
											type="button"
											onClick={handleResendVerification}
											disabled={resendStatus === "sending" || resendStatus === "sent"}
											className="mt-1 font-medium underline underline-offset-4 hover:no-underline disabled:no-underline disabled:opacity-70"
										>
											{resendStatus === "idle" && "Resend verification email"}
											{resendStatus === "sending" && "Sending..."}
											{resendStatus === "sent" && "Verification email sent!"}
										</button>
									)}
								</div>
							)}
							<Field>
								<FieldLabel htmlFor="email">Email</FieldLabel>
								<Input id="email" type="email" placeholder="m@example.com" required />
							</Field>
							<Field>
								<div className="flex items-center">
									<FieldLabel htmlFor="password">Password</FieldLabel>
									<button
										type="button"
										className="ml-auto inline-block text-sm underline-offset-4 hover:underline"
									>
										Forgot your password?
									</button>
								</div>
								<Input id="password" type="password" required />
							</Field>
							<Field>
								<Button type="submit" disabled={loading}>
									{loading ? "Signing in..." : "Login"}
								</Button>
								<Button variant="outline" type="button">
									Login with Google
								</Button>
								<FieldDescription className="text-center">
									Don&apos;t have an account? <a href="/sign-up">Sign up</a>
								</FieldDescription>
							</Field>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</div>
	);
}
