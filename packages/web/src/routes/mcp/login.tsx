import { createFileRoute, redirect } from "@tanstack/react-router";
import { mcpOwnerReturnTo, readMcpOAuthQuery } from "@/lib/mcp-oauth-query";

/** Preserve the provider's signed query through the existing login, legal, and onboarding continuation. */
export const Route = createFileRoute("/mcp/login")({
	beforeLoad: ({ location }) => {
		const returnTo = mcpOwnerReturnTo(readMcpOAuthQuery(location.searchStr));

		throw redirect({
			href: `/auth/sign-in?reauthenticate=true&redirectTo=${encodeURIComponent(returnTo)}`,
			replace: true,
		});
	},
});
