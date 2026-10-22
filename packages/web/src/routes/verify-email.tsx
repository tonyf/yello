import { getAuthLinkURL } from "@better-auth-ui/core";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { z } from "zod";
import { authClient, invalidateSessionQuery, sessionQueryOptions } from "@/lib/auth-client";
import { verificationDestination } from "@/lib/auth/verification-redirect";
import { queryClient } from "@/lib/query-client";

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

export function VerifyEmailResult({ token, callbackURL }: { token: string; callbackURL: string }) {
	const navigate = useNavigate();
	const destination = verificationDestination(callbackURL, window.location.origin);
	const [status, setStatus] = useState<"loading" | "success" | "signIn" | "error">(token ? "loading" : "error");
	const [errorMessage, setErrorMessage] = useState(token ? "" : "No verification token provided.");

	useEffect(() => {
		if (!token) return;

		const verify = async () => {
			try {
				const { error } = await authClient.verifyEmail({ query: { token } });

				if (error) {
					setStatus("error");
					setErrorMessage(error.message || "Failed to verify email. The link may have expired.");

					return;
				}

				/*
				 * The server signs you in only in the browser that signed up.
				 * Anywhere else, the email is verified and you sign in as usual.
				 */
				await invalidateSessionQuery();
				const session = await queryClient.fetchQuery(sessionQueryOptions);

				// A browser signed in as someone else must not continue as them, so the
				// session counts only when it belongs to the address this link verified.
				// The server accepted the token, so its payload is a verified JWT body.
				const payload = token.split(".")[1]?.replace(/-/g, "+").replace(/_/g, "/") ?? "";
				const { email } = z.object({ email: z.string() }).parse(JSON.parse(atob(payload)));
				const signedIn = session.data?.user.email === email;
				setStatus(signedIn ? "success" : "signIn");
				setTimeout(
					() =>
						navigate({
							to: signedIn ? destination : getAuthLinkURL("/auth/sign-in", destination),
							replace: true,
						}),
					1000,
				);
			} catch {
				setStatus("error");
				setErrorMessage("An unexpected error occurred. Please try again.");
			}
		};

		verify();
	}, [token, destination, navigate]);

	return (
		<div className="flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<div className="w-full max-w-md text-center">
				{status === "loading" && (
					<>
						<div className="mx-auto mb-6 h-10 w-10 animate-spin rounded-full border-4 border-highlight border-t-transparent" />
						<h1 className="display text-2xl">Verifying your email</h1>
						<p className="mt-2 text-muted-foreground">Please wait while we verify your email address.</p>
					</>
				)}

				{(status === "success" || status === "signIn") && (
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
								className="text-success-foreground"
								// oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- This inline SVG supplies the named status graphic; an img cannot contain its vector paths.
								role="img"
							>
								<title>Success</title>
								<path d="M20 6 9 17l-5-5" />
							</svg>
						</div>
						<h1 className="display text-2xl">Email verified</h1>
						<p className="mt-2 text-muted-foreground">
							{status === "success"
								? "Your email is verified. Taking you to Yello…"
								: "Your email is verified. Taking you to sign in…"}
						</p>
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
						<h1 className="display text-2xl">Verification failed</h1>
						<p className="mt-2 text-muted-foreground">{errorMessage}</p>
						<Link
							to={getAuthLinkURL("/auth/sign-in", destination)}
							className="mt-6 inline-block text-sm text-highlight underline underline-offset-4 hover:no-underline"
						>
							Back to login
						</Link>
					</>
				)}
			</div>
		</div>
	);
}
