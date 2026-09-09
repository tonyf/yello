import { createFileRoute } from "@tanstack/react-router";
import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { PublicationApprovePage } from "./-publication-approve-page";
export const Route = createFileRoute("/device/publish")({
	validateSearch: (search: Record<string, unknown>) => ({
		request: typeof search.request === "string" ? search.request : "",
		code: typeof search.code === "string" ? search.code : "",
	}),
	beforeLoad: async ({ location }) => ({
		session: await requireOnboardedSession(location.href),
	}),
	component: PublicationApprovePage,
});
