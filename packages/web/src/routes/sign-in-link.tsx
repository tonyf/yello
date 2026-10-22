import { createFileRoute, Link } from "@tanstack/react-router";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Wordmark } from "@/components/wordmark";

const SignInLinkSearch = z.object({
	token: z.string().catch(""),
	callbackURL: z.string().optional().catch(undefined),
	errorCallbackURL: z.string().optional().catch(undefined),
	newUserCallbackURL: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/sign-in-link")({
	validateSearch: (search) => SignInLinkSearch.parse(search),
	component: SignInLinkPage,
});

/**
 * Magic-link emails land here instead of on the verify endpoint. Mail scanners fetch links but don't
 * click buttons, so the single-use token is spent only when the person signs in.
 */
function SignInLinkPage() {
	const search = Route.useSearch();

	// Better Auth validates the callback URLs against trusted origins when the token is verified.
	const params = new URLSearchParams({ token: search.token });

	for (const [key, value] of [
		["callbackURL", search.callbackURL],
		["errorCallbackURL", search.errorCallbackURL],
		["newUserCallbackURL", search.newUserCallbackURL],
	] as const)
		if (value) params.set(key, value);

	return (
		<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<Link className="workspace-brand" to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<Card className="w-full max-w-sm">
				<CardHeader>
					<CardTitle>Sign in to Yello</CardTitle>
					<CardDescription>This link works once and expires 10 minutes after it was sent.</CardDescription>
				</CardHeader>
				<CardContent>
					<Button
						className="w-full"
						disabled={!search.token}
						onClick={() =>
							window.location.assign(
								`${import.meta.env.VITE_SERVER_URL ?? ""}/api/auth/magic-link/verify?${params.toString()}`,
							)
						}
					>
						Sign in
					</Button>
				</CardContent>
			</Card>
		</main>
	);
}
