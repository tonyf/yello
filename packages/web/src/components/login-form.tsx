import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { authClient, invalidateSessionQuery } from "@/lib/auth-client";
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
	const [mode, setMode] = useState<"login" | "forgot">("login");
	const [forgotEmail, setForgotEmail] = useState("");
	const [forgotError, setForgotError] = useState<string | null>(null);
	const [forgotLoading, setForgotLoading] = useState(false);
	const [forgotSent, setForgotSent] = useState(false);
	const router = useRouter();

	const handleResendVerification = async () => {
		if (!lastEmail || resendStatus === "sending") return;
		setResendStatus("sending");

		const { error } = await authClient.sendVerificationEmail({
			email: lastEmail,
		});

		setResendStatus(error ? "idle" : "sent");
	};

	if (mode === "forgot") {
		return (
			<div className={cn("flex flex-col gap-6", className)} {...props}>
				<LoginPasswordReset
					forgotSent={forgotSent}
					setMode={setMode}
					setForgotSent={setForgotSent}
					setForgotError={setForgotError}
					setForgotLoading={setForgotLoading}
					forgotEmail={forgotEmail}
					forgotError={forgotError}
					setForgotEmail={setForgotEmail}
					forgotLoading={forgotLoading}
				/>
			</div>
		);
	}

	return (
		<div className={cn("flex flex-col gap-6", className)} {...props}>
			<Card>
				<CardHeader>
					<CardTitle>Login to your account</CardTitle>
					<CardDescription>Enter your email below to login to your account</CardDescription>
				</CardHeader>
				<CardContent>
					<form
						key="login"
						onSubmit={async (e) => {
							e.preventDefault();
							setError(null);
							setErrorCode(null);
							setResendStatus("idle");
							setLoading(true);

							const form = e.currentTarget;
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
								await invalidateSessionQuery();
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
										onClick={(e) => {
											const emailInput = e.currentTarget.form?.elements.namedItem("email");

											if (emailInput instanceof HTMLInputElement && emailInput.value) {
												setForgotEmail(emailInput.value);
											}

											setMode("forgot");
										}}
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

function LoginPasswordReset({
	forgotSent,
	setMode,
	setForgotSent,
	setForgotError,
	setForgotLoading,
	forgotEmail,
	forgotError,
	setForgotEmail,
	forgotLoading,
}: {
	forgotSent: boolean;
	setMode: (mode: "login" | "forgot") => void;
	setForgotSent: (sent: boolean) => void;
	setForgotError: (error: string | null) => void;
	setForgotLoading: (loading: boolean) => void;
	forgotEmail: string;
	forgotError: string | null;
	setForgotEmail: (email: string) => void;
	forgotLoading: boolean;
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>Reset your password</CardTitle>
				<CardDescription>
					{forgotSent
						? "Check your inbox for the next step."
						: "Enter your email and we'll send you a password reset link."}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{forgotSent ? (
					<FieldGroup>
						<p className="text-sm">If an account exists for that email, we sent a password reset link.</p>
						<FieldDescription className="text-center">
							<button
								type="button"
								onClick={() => {
									setMode("login");
									setForgotSent(false);
									setForgotError(null);
								}}
								className="underline underline-offset-4 hover:no-underline"
							>
								Back to login
							</button>
						</FieldDescription>
					</FieldGroup>
				) : (
					<form
						key="forgot-password"
						onSubmit={async (e) => {
							e.preventDefault();
							setForgotError(null);
							setForgotLoading(true);

							const { error } = await authClient.requestPasswordReset({
								email: forgotEmail,
								redirectTo: "/reset-password",
							});

							setForgotLoading(false);

							if (error) {
								setForgotError(error.message ?? "Failed to send reset link. Please try again.");

								return;
							}

							setForgotSent(true);
						}}
					>
						<FieldGroup>
							{forgotError && (
								<div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
									{forgotError}
								</div>
							)}
							<Field>
								<FieldLabel htmlFor="forgot-email">Email</FieldLabel>
								<Input
									id="forgot-email"
									type="email"
									placeholder="m@example.com"
									value={forgotEmail}
									onChange={(e) => setForgotEmail(e.target.value)}
									required
								/>
							</Field>
							<Field>
								<Button type="submit" disabled={forgotLoading}>
									{forgotLoading ? "Sending..." : "Send reset link"}
								</Button>
								<FieldDescription className="text-center">
									<button
										type="button"
										onClick={() => {
											setMode("login");
											setForgotError(null);
										}}
										className="underline underline-offset-4 hover:no-underline"
									>
										Back to login
									</button>
								</FieldDescription>
							</Field>
						</FieldGroup>
					</form>
				)}
			</CardContent>
		</Card>
	);
}
