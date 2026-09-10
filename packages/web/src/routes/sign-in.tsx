import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";

type SignInSearch = {
	redirect?: string;
};

export const Route = createFileRoute("/sign-in")({
	validateSearch: (search): SignInSearch => ({
		redirect: z.string().optional().catch(undefined).parse(search.redirect),
	}),
	beforeLoad: ({ search }) => {
		const href = search.redirect
			? `/auth/redirect?redirectTo=${encodeURIComponent(search.redirect)}`
			: "/auth/sign-in";

		throw redirect({ href, replace: true });
	},
});
