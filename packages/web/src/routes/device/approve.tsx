import { requireOnboardedSession } from "@/lib/auth/require-onboarded-session";
import { createFileRoute } from "@tanstack/react-router";
import { DeviceApprovePage } from "./-approve-page";

type ApproveSearch = {
	agent_id?: string;
	code?: string;
	user_code?: string;
	profile?: string;
};

export const Route = createFileRoute("/device/approve")({
	validateSearch: (search: Record<string, unknown>): ApproveSearch => ({
		agent_id: (search.agent_id as string) ?? undefined,
		code: (search.code as string) ?? undefined,
		user_code: (search.user_code as string) ?? undefined,
		profile: (search.profile as string) ?? undefined,
	}),
	beforeLoad: async ({ location }) => ({
		session: await requireOnboardedSession(location.href),
	}),
	component: DeviceApprovePage,
});
