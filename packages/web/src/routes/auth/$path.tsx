import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { Auth } from "@/components/auth/auth";
import { Wordmark } from "@/components/wordmark";
import { authClient } from "@/lib/auth-client";

type AuthSearch = {
	redirectTo?: string;
	reauthenticate?: boolean;
};

export const Route = createFileRoute("/auth/$path")({
	validateSearch: (search): AuthSearch => ({
		...search,
		redirectTo: z.string().optional().catch(undefined).parse(search.redirectTo),
		reauthenticate: z.boolean().optional().catch(undefined).parse(search.reauthenticate),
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

	return (
		<main className="workspace-auth flex min-h-svh w-full items-center justify-center p-6 md:p-10">
			<Link className="workspace-brand" to="/" aria-label="Yello home">
				<Wordmark />
			</Link>
			<Auth path={path} />
		</main>
	);
}
