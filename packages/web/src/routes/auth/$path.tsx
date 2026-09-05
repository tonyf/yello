import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { Wordmark } from "@/components/wordmark";
import { Auth } from "@/components/auth/auth";
import { authClient } from "@/lib/auth-client";

type AuthSearch = Record<string, unknown> & {
	redirectTo?: string;
};

export const Route = createFileRoute("/auth/$path")({
	validateSearch: (search: Record<string, unknown>): AuthSearch => ({
		...search,
		redirectTo: typeof search.redirectTo === "string" ? search.redirectTo : undefined,
	}),
	beforeLoad: async ({ params, search }) => {
		if (params.path !== "sign-in") return;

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
