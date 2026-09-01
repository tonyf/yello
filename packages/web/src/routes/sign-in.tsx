import { createFileRoute, redirect } from "@tanstack/react-router";

type SignInSearch = {
	redirect?: string;
};

export const Route = createFileRoute("/sign-in")({
	validateSearch: (search: Record<string, unknown>): SignInSearch => ({
		redirect: typeof search.redirect === "string" ? search.redirect : undefined,
	}),
	beforeLoad: ({ search }) => {
		const href = search.redirect
			? `/auth/redirect?redirectTo=${encodeURIComponent(search.redirect)}`
			: "/auth/sign-in";
		throw redirect({ href, replace: true });
	},
});
