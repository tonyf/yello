import { createFileRoute, useLocation } from "@tanstack/react-router";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { readMcpOAuthQuery } from "@/lib/mcp-oauth-query";
import { McpAuthorization } from "./-authorize-page";

export const Route = createFileRoute("/mcp/authorize")({
	beforeLoad: async ({ location }) => ({ session: await requireOnboardedSession(location.href) }),
	component: McpAuthorizePage,
});

function McpAuthorizePage() {
	const { session } = Route.useRouteContext();
	const query = useLocation({ select: (location) => readMcpOAuthQuery(location.searchStr) });

	return <McpAuthorization key={`${session.user.id}:${query}`} oauthQuery={query} viewer={session.user} />;
}
