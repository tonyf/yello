import { createFileRoute, redirect } from "@tanstack/react-router";

/** Preserve the provider's signed query through the existing login, legal, and onboarding continuation. */
export const Route = createFileRoute("/mcp/login")({
	beforeLoad: ({ location }) => {
		const returnTo = `/mcp/authorize${location.searchStr}`;

		throw redirect({
			href: `/auth/sign-in?reauthenticate=true&redirectTo=${encodeURIComponent(returnTo)}`,
			replace: true,
		});
	},
});
