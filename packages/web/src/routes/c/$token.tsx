import { createFileRoute } from "@tanstack/react-router";
import { sessionQueryOptions } from "@/lib/auth-client";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { queryClient } from "@/lib/query-client";
import { ConnectLinkPage } from "./-connect-link-page";

export const Route = createFileRoute("/c/$token")({
	head: () => ({ meta: [{ name: "robots", content: "noindex" }] }),
	beforeLoad: async ({ location }) => {
		let session = await queryClient.fetchQuery(sessionQueryOptions);

		// A cached signed-out response must not hide a sign-in that just brought the person back here.
		if (!session.data) session = await queryClient.fetchQuery({ ...sessionQueryOptions, staleTime: 0 });

		// Signed-out visitors see the invitation. Signed-in people finish legal and profile setup first,
		// because connecting needs both, and then come straight back here.
		if (session.data) await requireOnboardedSession(location.href);

		return { signedIn: Boolean(session.data) };
	},
	component: ConnectLinkRoute,
});

function ConnectLinkRoute() {
	const { token } = Route.useParams();
	const { signedIn } = Route.useRouteContext();

	return <ConnectLinkPage token={token} signedIn={signedIn} />;
}
