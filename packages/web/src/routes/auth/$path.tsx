import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { Auth } from "@/components/auth/auth";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Wordmark } from "@/components/wordmark";
import { authClient } from "@/lib/auth-client";

type AuthSearch = {
	redirectTo?: string;
	reauthenticate?: boolean;
	error?: string;
};

// Better Auth returns OAuth and magic-link failures here as ?error=<code>.
const AUTH_ERRORS = new Map([
	["INVALID_TOKEN", "That sign-in link has expired or was already used. Request a new one."],
	["EXPIRED_TOKEN", "That sign-in link has expired or was already used. Request a new one."],
	[
		"account_not_linked",
		"That email already has a Yello account. Sign in with your email, then connect this provider in Settings.",
	],
]);

const DEFAULT_AUTH_ERROR =
	"We couldn't finish signing you in. If your provider hasn't verified your email, verify it there or use email instead.";

export const Route = createFileRoute("/auth/$path")({
	validateSearch: (search): AuthSearch => ({
		...search,
		redirectTo: z.string().optional().catch(undefined).parse(search.redirectTo),
		reauthenticate: z.boolean().optional().catch(undefined).parse(search.reauthenticate),
		error: z.string().optional().catch(undefined).parse(search.error),
	}),
	beforeLoad: async ({ params, search }) => {
		if (params.path !== "sign-in" || search.reauthenticate) return;

		const session = await authClient.getSession();

		if (!session.data) return;

		const redirectTo = search.redirectTo?.trim() || "/dashboard";
		throw redirect({
			href: `/auth/redirect?redirectTo=${encodeURIComponent(redirectTo)}`,
			replace: true,
		});
	},
	component: AuthPage,
});

function AuthPage() {
	const { path } = Route.useParams();
	const { error } = Route.useSearch();

	return (
		<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<Link className="workspace-brand" to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<div className="flex w-full max-w-sm flex-col gap-4">
				{error && (
					<Alert variant="destructive">
						<AlertTitle>Sign-in didn't finish</AlertTitle>
						<AlertDescription>{AUTH_ERRORS.get(error) ?? DEFAULT_AUTH_ERROR}</AlertDescription>
					</Alert>
				)}
				<Auth path={path} />
			</div>
		</main>
	);
}
