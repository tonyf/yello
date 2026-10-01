import { createFileRoute, useLocation } from "@tanstack/react-router";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { McpAuthorization } from "./-authorize-page";

export const Route = createFileRoute("/mcp/authorize")({
	beforeLoad: async ({ location }) => ({ session: await requireOnboardedSession(location.href) }),
	component: McpAuthorizePage,
});

function McpAuthorizePage() {
	const { session } = Route.useRouteContext();
	const query = useLocation({ select: (location) => location.searchStr.slice(1) });

	return <McpAuthorization key={`${session.user.id}:${query}`} oauthQuery={query} viewer={session.user} />;
}
