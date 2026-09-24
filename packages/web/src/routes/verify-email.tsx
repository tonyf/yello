import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { verificationSignInURL } from "@/lib/auth/verification-redirect";

export const Route = createFileRoute("/verify-email")({
	validateSearch: (search) => ({
		token: z.string().catch("").parse(search.token),
		callbackURL: z.string().catch("/auth/sign-in").parse(search.callbackURL),
	}),
	component: VerifyEmailPage,
});

function VerifyEmailPage() {
	const { token, callbackURL } = Route.useSearch();

	return <VerifyEmailResult key={token} token={token} callbackURL={callbackURL} />;
}

function VerifyEmailResult({ token, callbackURL }: { token: string; callbackURL: string }) {
	const navigate = useNavigate();
	const signInURL = verificationSignInURL(callbackURL, window.location.origin);
	const [status, setStatus] = useState<"loading" | "success" | "error">(token ? "loading" : "error");
	const [errorMessage, setErrorMessage] = useState(token ? "" : "No verification token provided.");

	useEffect(() => {
		if (!token) return;

		const verify = async () => {
			try {
				const params = new URLSearchParams({ token });
				// Better Auth mounts this wildcard route outside ApiType, so it intentionally remains a raw fetch.
				const response = await fetch(`/api/auth/verify-email?${params.toString()}`, { redirect: "manual" });

				if (response.ok || response.status === 302 || response.type === "opaqueredirect") {
					setStatus("success");
					setTimeout(() => navigate({ to: signInURL, replace: true }), 2000);
				} else {
					const data = await response.json().catch(() => null);
					setStatus("error");
					setErrorMessage(data?.message || "Failed to verify email. The link may have expired.");
				}
			} catch {
				setStatus("error");
				setErrorMessage("An unexpected error occurred. Please try again.");
			}
		};

		verify();
	}, [token, signInURL, navigate]);

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="w-full max-w-md text-center">
				{status === "loading" && (
					<>
						<div className="mx-auto mb-6 h-10 w-10 animate-spin rounded-full border-4 border-primary border-t-transparent" />
						<h1 className="text-2xl font-semibold tracking-tight">Verifying your email</h1>
						<p className="mt-2 text-muted-foreground">Please wait while we verify your email address.</p>
					</>
				)}

				{status === "success" && (
					<>
						<div className="mx-auto mb-6 flex h-12 w-12 items-center justify-center rounded-full bg-chart-2/15 dark:bg-chart-2/20">
							<svg
								xmlns="http://www.w3.org/2000/svg"
								width="24"
								height="24"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
								className="text-chart-2"
								// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- This inline SVG supplies the named status graphic; an img cannot contain its vector paths.
								role="img"
							>
								<title>Success</title>
								<path d="M20 6 9 17l-5-5" />
							</svg>
						</div>
						<h1 className="text-2xl font-semibold tracking-tight">Email verified</h1>
						<p className="mt-2 text-muted-foreground">Your email is verified. Taking you to sign in&hellip;</p>
					</>
				)}

				{status === "error" && (
					<>
						<div className="mx-auto mb-6 flex h-12 w-12 items-center justify-center rounded-full bg-destructive/10 dark:bg-destructive/20">
							<svg
								xmlns="http://www.w3.org/2000/svg"
								width="24"
								height="24"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="2"
								strokeLinecap="round"
								strokeLinejoin="round"
								className="text-destructive"
								// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- This inline SVG supplies the named status graphic; an img cannot contain its vector paths.
								role="img"
							>
								<title>Error</title>
								<circle cx="12" cy="12" r="10" />
								<line x1="15" y1="9" x2="9" y2="15" />
								<line x1="9" y1="9" x2="15" y2="15" />
							</svg>
						</div>
						<h1 className="text-2xl font-semibold tracking-tight">Verification failed</h1>
						<p className="mt-2 text-muted-foreground">{errorMessage}</p>
						<Link
							to={signInURL}
							className="mt-6 inline-block text-sm text-primary underline underline-offset-4 hover:no-underline"
						>
							Back to login
						</Link>
					</>
				)}
			</div>
		</div>
	);
}
